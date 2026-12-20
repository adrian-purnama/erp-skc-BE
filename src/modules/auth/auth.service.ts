import * as bcrypt from "bcrypt";
import type { Types } from "mongoose";
import { deleteFileIfExists, uploadFile } from "../../core/gridfs";
import type {
  LinkGoogleInDto,
  ProfileOutDto,
  UpdateProfileInDto,
  UploadProfilePictureInDto,
  UploadProfilePictureOutDto,
} from "../../dto/profile.dto";
import type { RegisterInDto, RegisterOutDto } from "../../dto/register.dto";
import {
  GoogleLoginInDto,
  LoginInDto,
  LoginOutDto,
} from "../../dto/login.dto";
import {
  ResetPasswordInDto,
  ResetPasswordOutDto,
} from "../../dto/resetPassword.dto";
import type { SendOtpInDto } from "../../dto/sendOtp.dto";
import { env } from "../../core/env";
import { logger } from "../../core/logger";
import { UserModel } from "../../models/user.model";
import type {
  DashboardMetricsOutDto,
  SaveDashboardMetricsInDto,
} from "../../dto/dashboardMetrics.dto";
import { assertUploadFile } from "../../validation/uploadFile";
import { verifyGoogleIdToken, type GoogleIdentity } from "../../utils/googleIdToken";
import { signAccessToken } from "../../utils/jwt";
import { isDuplicateKeyError } from "../../utils/shared";
import { appConfigService } from "../appConfig";
import { mailer } from "../mail";
import { OtpService } from "../otp";

const PROFILE_PICTURE_MAX_BYTES = 2 * 1024 * 1024;
const PROFILE_PICTURE_MIME = new Set(["image/png", "image/jpeg"]);

function profilePictureUrl(
  id: Types.ObjectId | null | undefined,
): string | null {
  return id ? `/media/${id.toString()}` : null;
}

function encodeResetToken(email: string, otp: string): string {
  return Buffer.from(JSON.stringify({ email, otp }), "utf8").toString(
    "base64url",
  );
}

function toProfileOut(user: {
  email?: string;
  fullName?: string;
  profilePicture?: Types.ObjectId | null;
  googleId?: string;
  googleEmail?: string;
}): ProfileOutDto {
  return {
    email: user.email ?? "",
    fullName: user.fullName?.trim() ?? "",
    profilePicture: profilePictureUrl(user.profilePicture),
    googleEmail: user.googleId ? (user.googleEmail ?? "") : null,
  };
}

async function verifyGoogle(credential: string): Promise<GoogleIdentity> {
  if (!env.googleClientId) {
    throw new Error("Google sign-in is not configured");
  }
  return verifyGoogleIdToken(credential, env.googleClientId);
}

export class AuthService {
  private readonly source = "auth/auth.service.ts";

  async sendOtp(input: SendOtpInDto): Promise<boolean> {
    const email = input.email;
    const isResetPassword = input.isResetPassword ?? false;
    const otpService = new OtpService();
    const method = "sendOtp";

    const user = await UserModel.findOne({ email });
    if (isResetPassword) {
      if (!user) {
        // Same response as a real send so the endpoint can't enumerate accounts.
        logger.debug(`Reset requested for unknown email ${email}`, this.source, method);
        return true;
      }
    } else if (user) {
      throw new Error("Email already registered");
    }

    const saved = await otpService.assignOtpWithMail(email);
    if (!saved) {
      logger.error(`Failed to save OTP for ${email}`, this.source, method);

      return false;
    }

    if (isResetPassword) {
      const token = encodeResetToken(email, otpService.otp);
      const resetUrl = `${env.frontendUrl}/reset-password?token=${token}`;
      const sent = await mailer.sendResetPasswordLink(email, resetUrl);

      if (!sent) {
        logger.error(
          `Failed to send reset password email to ${email}`,
          this.source,
          method,
        );

        return false;
      }
      logger.debug(`Reset password link sent to ${email}`, this.source, method);
      return true;
    }

    const sent = await mailer.sendOtp(email, otpService.otp);
    if (!sent) {
      logger.error(`Failed to send OTP email to ${email}`, this.source, method);
      return false;
    }

    logger.debug(`OTP sent successfully to ${email}`, this.source, method);
    return true;
  }

  async register(input: RegisterInDto): Promise<RegisterOutDto> {
    const email = input.email;
    const otp = input.otp;
    const password = input.password;
    const method = "register";
    const userExist = await UserModel.findOne({ email });

    if (userExist) {
      throw new Error("Email already registered");
    }

    if (!appConfigService.openRegister && !appConfigService.firstRegister) {
      throw new Error("Registration is closed, please contact admin");
    }

    const otpService = new OtpService();
    const ok = await otpService.validateAndConsume(email, otp);
    if (!ok) {
      throw new Error("Invalid or expired OTP");
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const isFirstRegister = await appConfigService.claimFirstAdmin();
    if (!isFirstRegister && !appConfigService.openRegister) {
      // Lost the first-admin race while registration is closed.
      throw new Error("Registration is closed, please contact admin");
    }

    try {
      const user = await UserModel.create({
        email,
        hashedPassword,
        roles: isFirstRegister ? ["super_admin"] : [],
      });

      const token = signAccessToken({
        userId: user.id,
        email: user.email!,
        rememberMe: false,
      });

      logger.debug(`User registered: ${email}`, this.source, method);

      return {
        email,
        jwt: token,
      };
    } catch (error) {
      if (isFirstRegister) await appConfigService.releaseFirstAdmin();
      if (isDuplicateKeyError(error)) {
        throw new Error("Email already registered");
      }
      logger.error(
        error instanceof Error ? error.message : String(error),
        this.source,
        method,
      );
      throw error;
    }
  }

  async login(input: LoginInDto): Promise<LoginOutDto> {
    const email = input.email;
    const password = input.password;
    const rememberMe = input.rememberMe ?? false;
    const method = "login";

    if (!appConfigService.openLogin) {
      throw new Error("Login is closed, please contact admin");
    }

    const user = await UserModel.findOne({ email });
    if (!user?.hashedPassword) {
      throw new Error("Invalid email or password");
    }

    const match = await bcrypt.compare(password, user.hashedPassword);
    if (!match) {
      throw new Error("Invalid email or password");
    }

    if (user.isBlocked) {
      throw new Error("User is blocked, please contact admin");
    }

    const token = signAccessToken({
      userId: user.id,
      email: user.email!,
      rememberMe,
    });

    logger.debug(`User logged in: ${email}`, this.source, method);

    return {
      email: user.email!,
      jwt: token,
    };
  }

  /** Signs in the user whose account is linked to this Google account. */
  async loginWithGoogle(input: GoogleLoginInDto): Promise<LoginOutDto> {
    const method = "loginWithGoogle";

    if (!appConfigService.openLogin) {
      throw new Error("Login is closed, please contact admin");
    }

    const google = await verifyGoogle(input.credential);
    const user = await UserModel.findOne({ googleId: google.sub });
    if (!user) {
      throw new Error(
        "This Google account is not linked to any user. Sign in with your password, then link Google from your profile.",
      );
    }

    if (user.isBlocked) {
      throw new Error("User is blocked, please contact admin");
    }

    const token = signAccessToken({
      userId: user.id,
      email: user.email!,
      rememberMe: input.rememberMe ?? false,
    });

    logger.debug(`User logged in with Google: ${user.email}`, this.source, method);

    return {
      email: user.email!,
      jwt: token,
    };
  }

  async linkGoogle(userId: string, input: LinkGoogleInDto): Promise<ProfileOutDto> {
    const method = "linkGoogle";
    const google = await verifyGoogle(input.credential);

    const user = await UserModel.findById(userId);
    if (!user) {
      throw new Error("User not found");
    }
    if (user.googleId === google.sub) {
      return toProfileOut(user);
    }
    if (user.googleId) {
      throw new Error("Unlink your current Google account first");
    }

    const taken = await UserModel.exists({
      googleId: google.sub,
      _id: { $ne: user._id },
    });
    if (taken) {
      throw new Error("This Google account is already linked to another user");
    }

    user.googleId = google.sub;
    user.googleEmail = google.email;
    try {
      await user.save();
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new Error("This Google account is already linked to another user");
      }
      throw error;
    }

    logger.debug(
      `Google account ${google.email} linked to ${user.email}`,
      this.source,
      method,
    );
    return toProfileOut(user);
  }

  async unlinkGoogle(userId: string): Promise<ProfileOutDto> {
    const method = "unlinkGoogle";
    const user = await UserModel.findByIdAndUpdate(
      userId,
      { $unset: { googleId: 1, googleEmail: 1 } },
      { returnDocument: "after" },
    );
    if (!user) {
      throw new Error("User not found");
    }

    logger.debug(`Google account unlinked from ${user.email}`, this.source, method);
    return toProfileOut(user);
  }

  async resetPassword(input: ResetPasswordInDto): Promise<ResetPasswordOutDto> {
    const email = input.email;
    const otp = input.otp;
    const password = input.password;
    const method = "resetPassword";

    const otpService = new OtpService();
    const ok = await otpService.validateAndConsume(email, otp);
    if (!ok) {
      throw new Error("Invalid or expired OTP");
    }

    const user = await UserModel.findOne({ email });
    if (!user) {
      throw new Error("Invalid or expired OTP");
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    await UserModel.updateOne(
      { email },
      { hashedPassword, passwordChangedAt: new Date() },
    );
    logger.debug(`Password reset for ${email}`, this.source, method);

    return { email };
  }

  async getProfile(userId: string): Promise<ProfileOutDto> {
    const user = await UserModel.findById(userId);
    if (!user) {
      throw new Error("User not found");
    }
    return toProfileOut(user);
  }

  async getDashboardMetrics(userId: string): Promise<DashboardMetricsOutDto> {
    const user = await UserModel.findById(userId).select({ dashboardMetrics: 1 });
    if (!user) throw new Error("User not found");
    return Object.fromEntries(user.dashboardMetrics ?? new Map<string, string[]>());
  }

  async saveDashboardMetrics(
    userId: string,
    input: SaveDashboardMetricsInDto,
  ): Promise<DashboardMetricsOutDto> {
    const user = await UserModel.findByIdAndUpdate(
      userId,
      { $set: { [`dashboardMetrics.${input.dashboard}`]: input.metrics } },
      { returnDocument: "after" },
    ).select({ dashboardMetrics: 1 });
    if (!user) throw new Error("User not found");
    return Object.fromEntries(user.dashboardMetrics ?? new Map<string, string[]>());
  }

  async updateProfile(
    userId: string,
    input: UpdateProfileInDto,
  ): Promise<ProfileOutDto> {
    const method = "updateProfile";
    const user = await UserModel.findById(userId);
    if (!user) {
      throw new Error("User not found");
    }

    user.fullName = input.fullName;
    await user.save();
    logger.debug(`Profile updated for ${user.email}`, this.source, method);

    return toProfileOut(user);
  }

  async uploadProfilePicture(
    userId: string,
    input: UploadProfilePictureInDto,
  ): Promise<UploadProfilePictureOutDto> {
    const method = "uploadProfilePicture";

    assertUploadFile(
      {
        originalname: input.filename,
        mimetype: input.contentType,
        size: input.size,
      },
      PROFILE_PICTURE_MAX_BYTES,
    );

    if (!PROFILE_PICTURE_MIME.has(input.contentType)) {
      throw new Error("Profile picture must be a PNG or JPG");
    }

    const user = await UserModel.findById(userId);
    if (!user) {
      throw new Error("User not found");
    }

    const oldId = user.profilePicture ?? null;

    const uploaded = await uploadFile("public", {
      buffer: input.buffer,
      filename: input.filename,
      contentType: input.contentType,
      metadata: { kind: "profilePicture", userId },
    });

    try {
      user.profilePicture = uploaded.id;
      await user.save();
    } catch (error) {
      await deleteFileIfExists("public", uploaded.id);
      throw error;
    }

    if (oldId) {
      await deleteFileIfExists("public", oldId);
    }

    logger.debug(
      `Profile picture updated for ${user.email}`,
      this.source,
      method,
    );

    return {
      id: uploaded.id.toString(),
      url: `/media/${uploaded.id.toString()}`,
    };
  }
}
