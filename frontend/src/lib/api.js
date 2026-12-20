const axios = require("axios");

const rawUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
const API_URL = rawUrl.replace(/\/+$/, "") + (rawUrl.replace(/\/+$/, "").endsWith("/api") ? "" : "/api");

const api = axios.create({
  baseURL: API_URL,
  headers: {
    "Content-Type": "application/json",
  },
  withCredentials: true,
});

// Request interceptor: attach the in-memory access token (managed by auth).
// The token lives in memory only (never localStorage) for security.
api.interceptors.request.use((config) => {
  if (typeof window !== "undefined") {
    const token = window.knowledgeosToken;
    if (token) {
      config.headers = config.headers || {};
      config.headers.Authorization = `Bearer ${token}`;
    }
  }
  return config;
});

module.exports = api;
module.exports.default = api;
