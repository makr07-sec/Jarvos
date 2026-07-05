"""HelveticOAuth client stub — "Login with HelveticLabs" fleet SSO.

Not wired up in the template. To enable: register the app as a client with the
HelveticLabsWIKI authorization server, set the HELVETICOAUTH_* vars from
.env.example, then replace these 501 responses with the real Authorization Code
+ PKCE flow (authorize on https://helveticlabs.org, token/userinfo/introspect on
https://api.helveticlabs.org).
"""

from fastapi import APIRouter, HTTPException

router = APIRouter()

_NOT_WIRED = (
    "HelveticOAuth is not wired up in this template. "
    "Set the HELVETICOAUTH_* env vars and implement this route."
)


@router.get("/api/auth/oauth/helveticlabs")
def helveticlabs_login() -> dict[str, str]:
    """Would redirect the browser to the HelveticLabs authorize URL."""
    raise HTTPException(status_code=501, detail=_NOT_WIRED)


@router.get("/api/auth/oauth/helveticlabs/callback")
def helveticlabs_callback() -> dict[str, str]:
    """Would exchange ?code= for tokens at the HelveticLabs token endpoint."""
    raise HTTPException(status_code=501, detail=_NOT_WIRED)


@router.get("/api/helvetic-oauth/stats")
def helvetic_oauth_stats() -> dict[str, str]:
    """Would serve per-app stats (dual auth: local session or introspected Bearer token)."""
    raise HTTPException(status_code=501, detail=_NOT_WIRED)
