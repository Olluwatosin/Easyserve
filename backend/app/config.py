from pathlib import Path
from typing import List

from pydantic import model_validator
from pydantic_settings import BaseSettings

# Placeholder value shipped in .env.example — must never reach production.
_PLACEHOLDER_SECRET = "change-this-to-a-random-32-char-secret-key"


class Settings(BaseSettings):
    DATABASE_URL: str
    REDIS_URL: str = "redis://localhost:6379"
    SECRET_KEY: str
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60
    REFRESH_TOKEN_EXPIRE_DAYS: int = 30
    #: Cloudinary, in the single-URL form its own dashboard and SDKs use:
    #:
    #:     cloudinary://<api_key>:<api_secret>@<cloud_name>
    #:
    #: One value to copy, and the cloud name travels with the credential rather
    #: than being configured separately and getting out of step with it.
    #: Unset means menu photos go to local disk — correct for development and
    #: for a VPS with a real volume, wrong on a container host where the disk is
    #: wiped on every deploy. /health reports which store is live.
    CLOUDINARY_URL: str = ""

    #: Where uploads land in the media library. Keeps a venue's photos out of
    #: whatever else lives in the same Cloudinary account.
    CLOUDINARY_FOLDER: str = "easyserve/menu"

    #: Set to "true" by Render on everything it runs; never set it by hand. It
    #: says which proxy is in front, and so which header names the real client.
    RENDER: bool = False

    EXIT_PASS_DEFAULT_MINUTES: int = 10
    ENVIRONMENT: str = "development"
    ALLOWED_ORIGINS: str = "http://localhost:3000"
    # Public base URL of the customer-facing frontend — printed into table QR codes.
    # Where a guest is sent back to after paying. Must be the public web
# address in production — a guest redirected to localhost sees nothing.
    FRONTEND_URL: str = "http://localhost:3000"
    # Paystack pay-by-transfer. Empty key = feature disabled (endpoints return 503).
    PAYSTACK_SECRET_KEY: str = ""
    # Optional Sentry error tracking (no-op when empty).
    SENTRY_DSN: str = ""
    # Password recovery. Without RESEND_API_KEY + MAIL_FROM the reset link is
    # logged instead of emailed — fine for dev, never for production.
    RESEND_API_KEY: str = ""
    MAIL_FROM: str = ""
    PASSWORD_RESET_EXPIRE_MINUTES: int = 30
    # WhatsApp recovery (Meta Cloud API). Unset = codes are logged, not sent.
    WHATSAPP_TOKEN: str = ""
    WHATSAPP_PHONE_NUMBER_ID: str = ""
    WHATSAPP_RESET_TEMPLATE: str = "password_reset"
    # Codes are short, so they live shorter than links.
    PASSWORD_RESET_CODE_EXPIRE_MINUTES: int = 10
    # Public demo only. The reset endpoint also requires ENVIRONMENT="demo",
    # so setting this in production still cannot wipe a real venue.
    DEMO_RESET_TOKEN: str = ""
    # Where uploaded menu images and other static assets are stored on disk.
    STATIC_DIR: str = str(Path(__file__).resolve().parent.parent / "static")

    @property
    def allowed_origins_list(self) -> List[str]:
        return [o.strip() for o in self.ALLOWED_ORIGINS.split(",")]

    @model_validator(mode="after")
    def _validate_secret(self) -> "Settings":
        if self.ENVIRONMENT != "development":
            if self.SECRET_KEY == _PLACEHOLDER_SECRET or len(self.SECRET_KEY) < 32:
                raise ValueError(
                    "SECRET_KEY must be a unique value of at least 32 characters "
                    "outside development"
                )
        return self

    class Config:
        env_file = ".env"


settings = Settings()
