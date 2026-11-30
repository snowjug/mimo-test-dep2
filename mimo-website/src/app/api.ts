import axios from "axios";

// Always use Firebase Functions - the VITE_API_URL env var was pointing to old dead Northflank backend
const API_URL = import.meta.env.DEV
  ? (import.meta.env.VITE_API_URL || "http://localhost:3000")
  : "https://api-upqxuj7evq-uc.a.run.app";

const api = axios.create({
  baseURL: API_URL,
});

// Add a request interceptor to include the JWT token
api.interceptors.request.use(
  (config) => {
    const token = sessionStorage.getItem("jwtToken") || localStorage.getItem("jwtToken");
    
    // Explicitly prevent the standard user token from being injected into admin routes
    if (token && !config.url?.startsWith('/admin')) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Keep the session alive: the backend returns a renewed 30-day token in X-Session-Token while the customer is
// using the site (functions/src/middleware/auth.js). Store it where the current token lives.
function storeRenewedToken(headers: any) {
  const fresh = headers?.["x-session-token"];
  if (typeof fresh !== "string" || fresh.split(".").length !== 3) return;
  if (sessionStorage.getItem("jwtToken") && !localStorage.getItem("jwtToken")) sessionStorage.setItem("jwtToken", fresh);
  else localStorage.setItem("jwtToken", fresh);
}

// Sign out only when the session itself is bad (401: missing / invalid / expired token, or the account is
// gone). A 403 means "not allowed to open this one thing" (another order, another file) and must NOT wipe the
// customer's session: doing so replaced their account with a new empty guest and lost their print code.
api.interceptors.response.use(
  (response) => {
    storeRenewedToken(response.headers);
    return response;
  },
  (error) => {
    if (error.response && error.response.status === 401) {
      // Avoid redirect loops if they are already on the login page
      if (window.location.pathname !== '/' && window.location.pathname !== '/login' && !window.location.pathname.startsWith('/admin')) {
        localStorage.removeItem('jwtToken');
        sessionStorage.removeItem('jwtToken');
        window.location.href = '/';
      }
    }
    return Promise.reject(error);
  }
);

export default api;
