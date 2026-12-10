import { model, Schema, Types } from "mongoose";

export interface UserInterface {
  email?: string;
  /** Display name shown on the profile page. */
  fullName?: string;
  /** GridFS file id in the `public` bucket (`/media/:id`). */
  profilePicture?: Types.ObjectId | null;
  hashedPassword?: string;
  /** Google account id (`sub`) linked for "Sign in with Google"; one user per Google account. */
  googleId?: string;
  /** Email of the linked Google account, shown on the profile page. */
  googleEmail?: string;
  /** Tokens issued before this are rejected (see `isTokenRevoked`). */
  passwordChangedAt?: Date;
  isBlocked?: boolean;
  roles?: string[];
  /**
   * Metrics shown per dashboard, in order: `project → ["active-projects", …]`.
   * A missing dashboard means never customized (defaults apply).
   */
  dashboardMetrics?: Map<string, string[]>;
  createdAt?: Date;
  updatedAt?: Date;
}

const userSchema = new Schema<UserInterface>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
    },
    fullName: {
      type: String,
      required: false,
      default: "",
      trim: true,
    },
    profilePicture: {
      type: Schema.Types.ObjectId,
      required: false,
      default: null,
    },
    hashedPassword: {
      type: String,
      required: true,
    },
    googleId: {
      type: String,
      required: false,
    },
    googleEmail: {
      type: String,
      required: false,
    },
    passwordChangedAt: {
      type: Date,
      required: false,
    },
    isBlocked: {
      type: Boolean,
      required: true,
      default: false,
    },
    roles: {
      type: [String],
      required: true,
      default: [],
    },
    dashboardMetrics: {
      type: Map,
      of: [String],
      default: {},
    },
  },
  { timestamps: true },
);

// A Google account can be linked to at most one user (unset when unlinked).
userSchema.index(
  { googleId: 1 },
  { unique: true, partialFilterExpression: { googleId: { $type: "string" } } },
);

export const UserModel = model<UserInterface>("User", userSchema);
