/**
 * Stub — wire up by setting HELVETICOAUTH_CLIENT_ID and adding the backend routes.
 * For native builds, open the authorize URL via the Capacitor Browser plugin and
 * handle the redirect via App.addListener('appUrlOpen', ...).
 */
export default function HelveticOAuthButton() {
  return (
    <a
      href="/api/auth/oauth/helveticlabs"
      style={{
        display: "inline-block",
        padding: "0.25rem 0.75rem",
        border: "1px solid currentColor",
        borderRadius: "4px",
        color: "inherit",
        font: "inherit",
        textDecoration: "none",
      }}
    >
      Login with HelveticLabs
    </a>
  );
}
