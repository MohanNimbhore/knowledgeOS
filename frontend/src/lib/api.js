const axios = require("axios");

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

const api = axios.create({
  baseURL: API_URL,
  headers: {
    "Content-Type": "application/json",
  },
});

// Request interceptor: attach access token from memory (managed by auth store)
api.interceptors.request.use((config) => {
  // Access token is added by the auth store when available
  return config;
});

module.exports = api;
module.exports.default = api;
