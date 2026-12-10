export interface LoginInDto {
    email: string;
    password: string;
    rememberMe?: boolean;
}

export interface GoogleLoginInDto {
    /** Google ID token from Google Identity Services. */
    credential: string;
    rememberMe?: boolean;
}

export interface LoginOutDto {
    email: string;
    jwt: string;
}
