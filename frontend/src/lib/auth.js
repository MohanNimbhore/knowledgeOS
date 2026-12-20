/**
 * Authentication helpers for the frontend.
 */

const api = require("./api").default;

const TOKEN_KEY = "knowledgeos_access_token";

/**
 * Store the access token in memory (not localStorage for security).
 * @param {string} token - JWT access token
 */
function setToken(token) {
  window.knowledgeosToken = token;
}

/**
 * Get the stored access token.
 * @returns {string|null} Access token or null
 */
function getToken() {
  return window.knowledgeosToken || null;
}

/**
 * Remove the stored access token.
 */
function removeToken() {
  delete window.knowledgeosToken;
}

/**
 * Register a new user.
 * @param {Object} data - Registration data
 * @returns {Promise<Object>} Registration result
 */
async function register(data) {
  const response = await api.post("/auth/register", data);
  const { accessToken } = response.data.data || {};
  if (accessToken) {
    setToken(accessToken);
  }
  return response.data;
}

/**
 * Login a user.
 * @param {Object} data - Login data
 * @returns {Promise<Object>} Login result
 */
async function login(data) {
  const response = await api.post("/auth/login", data);
  const { accessToken } = response.data.data || {};
  if (accessToken) {
    setToken(accessToken);
  }
  return response.data;
}

/**
 * Refresh the access token.
 * @returns {Promise<Object>} Refresh result
 */
async function refresh() {
  const response = await api.post("/auth/refresh");
  const { accessToken } = response.data.data || {};
  if (accessToken) {
    setToken(accessToken);
  }
  return response.data;
}

/**
 * Logout the current user.
 * @returns {Promise<Object>} Logout result
 */
async function logout() {
  try {
    await api.post("/auth/logout");
  } catch (_err) {
    // Ignore errors during logout
  }
  removeToken();
  return { success: true };
}

/**
 * Get the current user profile.
 * @returns {Promise<Object>} User profile
 */
async function me() {
  const response = await api.get("/auth/me");
  return response.data;
}

/**
 * Select/switch the active organization.
 * @param {string} organizationId - Target organization UUID
 * @returns {Promise<Object>} Selection result with new access token
 */
async function selectOrganization(organizationId) {
  const response = await api.post("/auth/select-organization", {
    organizationId,
  });
  const { accessToken } = response.data.data || {};
  if (accessToken) {
    setToken(accessToken);
  }
  return response.data;
}

/**
 * Get the authorization header value.
 * @returns {Object} Headers object with Authorization
 */
function authHeaders() {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

module.exports = {
  setToken,
  getToken,
  removeToken,
  register,
  login,
  refresh,
  logout,
  selectOrganization,
  me,
  authHeaders,
  TOKEN_KEY,
};
