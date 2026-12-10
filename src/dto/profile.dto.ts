export interface ProfileOutDto {
  email: string;
  fullName: string;
  /** Absolute-path media URL (`/media/<id>`) or null. */
  profilePicture: string | null;
  /** Email of the linked Google account, or null when none is linked. */
  googleEmail: string | null;
}

export interface LinkGoogleInDto {
  /** Google ID token from Google Identity Services. */
  credential: string;
}

export interface UpdateProfileInDto {
  fullName: string;
}

export interface UploadProfilePictureInDto {
  buffer: Buffer;
  filename: string;
  contentType: string;
  size: number;
}

export interface UploadProfilePictureOutDto {
  id: string;
  url: string;
}
