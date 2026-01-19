/**
 * Centralized Constants
 * All magic numbers and configuration values
 */

export const AUTH = {
  SESSION_KEY: 'scenographist_session',
  TOKEN_EXPIRY_MS: 24 * 60 * 60 * 1000,
} as const;

export const LIMITS = {
  MAX_MESSAGE_LENGTH: 10000,
  MAX_FILE_SIZE_MB: 50,
  MAX_FILES_PER_UPLOAD: 10,
  MAX_TITLE_LENGTH: 200,
  MAX_DESCRIPTION_LENGTH: 2000,
  DEBOUNCE_MS: 300,
  THROTTLE_MS: 100,
  SEARCH_DEBOUNCE_MS: 250,
} as const;

export const PAGINATION = {
  DEFAULT_PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,
  SIDEBAR_VISIBLE_ITEMS: 5,
} as const;

export const UI = {
  TOAST_DURATION_MS: 5000,
  ANIMATION_DURATION_MS: 200,
  LOADING_DELAY_MS: 150,
} as const;

export const API_ENDPOINTS = {
  PROJECTS: '/api/projects',
  TASKS: '/api/tasks',
  CHATS: '/api/chats',
  SPRINTS: '/api/sprints',
  AUTH: {
    LOGIN: '/api/auth/login',
    REGISTER: '/api/auth/register',
    LOGOUT: '/api/logout',
    ME: '/api/auth/me',
  },
} as const;

export const GENERATION_DEFAULTS = {
  LIGHTING: 'natural',
  PERSPECTIVE: 'eye-level',
  RESOLUTION: 'high',
  ITERATIONS: 3,
  ASPECT_RATIO: '16:9',
  TIME_OF_DAY: 'day',
} as const;

export const OPTIONS = {
  LIGHTING: ['natural', 'dramatic', 'soft', 'studio', 'golden-hour', 'night', 'neon'],
  MATERIALS: ['wood', 'metal', 'fabric', 'glass', 'concrete', 'marble', 'leather', 'plastic'],
  PERSPECTIVES: ['eye-level', 'birds-eye', 'worms-eye', 'isometric', 'first-person', 'cinematic'],
  RESOLUTIONS: ['low', 'medium', 'high', 'ultra'],
  ASPECT_RATIOS: ['1:1', '4:3', '16:9', '21:9', '9:16'],
  TIME_OF_DAY: ['dawn', 'day', 'golden-hour', 'dusk', 'night'],
} as const;
