# Scenographist Dashboard

AI-powered scenography platform for set design, architecture, interior design, and film pre-visualization.

## Overview

Scenographist is a professional SaaS dashboard that provides designers, scenographers, architects, and film pre-vis teams with AI-powered tools to create stunning concepts, renders, and CAD outputs.

## Tech Stack

- **Frontend**: React + TypeScript + Vite
- **Styling**: Tailwind CSS + shadcn/ui components
- **Routing**: wouter
- **State Management**: React hooks + TanStack Query
- **Backend**: Express.js
- **Database**: PostgreSQL (Neon-backed via Replit)
- **Authentication**: Replit Auth with OIDC (Google, GitHub, X/Twitter, Apple, Email)
- **Storage**: In-memory (MemStorage) for projects, PostgreSQL for auth

## Project Structure

```
client/
├── src/
│   ├── components/
│   │   ├── ui/          # shadcn/ui components
│   │   ├── chat/        # Chat interface components
│   │   ├── app-sidebar.tsx
│   │   ├── theme-provider.tsx
│   │   └── theme-toggle.tsx
│   ├── pages/
│   │   ├── dashboard.tsx
│   │   ├── projects.tsx
│   │   ├── new-project.tsx
│   │   ├── project-detail.tsx
│   │   └── not-found.tsx
│   ├── lib/
│   │   ├── mockData.ts  # Mock project data
│   │   └── queryClient.ts
│   └── App.tsx
server/
├── routes.ts            # API routes
├── storage.ts           # In-memory storage
├── db.ts                # PostgreSQL database connection
├── stripeClient.ts      # Stripe credential management
├── stripeService.ts     # Stripe service layer
├── webhookHandlers.ts   # Stripe webhook processing
├── seed-products.ts     # Script to create Stripe products
├── services/
│   └── aiGeneration.ts  # AI content generation service (OpenAI, Hugging Face, Zoo.dev)
├── middleware/
│   └── security.ts      # Rate limiting, security headers, input sanitization
├── replit_integrations/
│   └── auth/            # Replit Auth OIDC integration
│       ├── replitAuth.ts
│       ├── storage.ts
│       ├── routes.ts
│       └── index.ts
└── index.ts
shared/
└── schema.ts            # TypeScript types and schemas
```

## Authentication

Native authentication system with multiple providers:
- **Email/Password**: Registration and login with bcrypt password hashing (12 rounds)
- **Google OAuth**: Sign in with Google using passport-google-oauth20
- **X/Twitter OAuth**: Sign in with X using passport-twitter
- **Session Storage**: PostgreSQL-backed sessions (1-week TTL via connect-pg-simple)
- **User Persistence**: User data stored in PostgreSQL users table

Auth Routes:
- `POST /api/auth/register` - Register new user with email/password
- `POST /api/auth/login` - Login with email/password
- `GET /api/auth/google` - Initiate Google OAuth flow
- `GET /api/auth/google/callback` - Google OAuth callback
- `GET /api/auth/twitter` - Initiate X/Twitter OAuth flow
- `GET /api/auth/twitter/callback` - X/Twitter OAuth callback
- `GET /api/auth/user` - Returns authenticated user data
- `POST /api/logout` - Destroys session and logs out user

## Security Features

- **Rate Limiting**: Auth endpoints (10 req/min), messages (30 req/min), default (100 req/min)
- **Security Headers**: X-Frame-Options, X-XSS-Protection, X-Content-Type-Options, Referrer-Policy
- **Input Sanitization**: Client-side (sanitize.ts) and server-side (sanitizeBody middleware)
- **XSS Protection**: Script tag removal, javascript: protocol blocking
- **Error Boundaries**: Graceful error handling prevents app crashes
- **Session Persistence**: 24-hour auth session with secure storage

## File Limits

- Max message length: 10,000 characters
- Max file size: 50 MB
- Max files per upload: 10

## Routes

- `/dashboard` - Overview with stats, quick actions, and recent projects
- `/projects` - Full project list with search/filter
- `/projects/new` - Multi-step project creation wizard
- `/projects/:id` - Project detail with chat interface

## Chat Types

1. **Concept** - Unlimited image renders, basic video, limited CAD
2. **Studio** - High-fidelity images, unlimited SD video, full CAD
3. **Production** - Team collaboration, custom features, priority support

## Chat Interface Features

### Action Buttons on Images
AI-generated images display action buttons for quick iteration:
- **Animate**: Calls `/api/animate` to convert the image to video animation using Hugging Face image-to-video models
- **Reiterate**: Calls `/api/iterate` to generate a refined variation with user-specified changes
- **Create CAD**: Populates prompt to generate a CAD version via `/api/generate` with mode: "CAD"

These buttons trigger backend API calls directly for immediate generation.

### Initial Prompt Flow
When creating a new project with an initial prompt:
1. Prompt is stored in sessionStorage during project creation
2. After navigating to project detail, a state machine handles auto-sending:
   - `idle` → `read` (reads from sessionStorage)
   - `read` → `creating_chat` or `sending`
   - `creating_chat` → `sending` (after chat created)
   - `sending` → `done` (after message sent)

### Resources Panel
Three sections for project files:
- **AI Outputs**: Generated images, videos, 3D models, CAD files
- **Human Outputs**: Sketches and references
- **Uploaded Files**: Chat attachments

### Parameters Panel
Both New Project and Project Detail pages feature an identical Parameters panel for structured prompt insertion:

**Sections:**
1. **Outputs Required**: Select generation modes (Image, Video, 3D, CAD)
2. **Spatial Program**: Dimensions (width, depth, height), capacity, density
3. **Material System**: Primary, secondary, accent, and sustainability materials
4. **Lighting & Atmosphere**: Type, intensity, time of day
5. **Visualization & Camera**: Camera view/angle selection
6. **Color & Mood**: Dominant color and emotional mood
7. **Design Style**: Hierarchical styles (primary, secondary, atmospheric, excluded)

**Parameter Format:**
When "Insert to Prompt" is clicked, parameters are prepended as structured text:
```
Spatial Program:
  Width: 25m
  Depth: 20m
  Height: 8m

Lighting:
  Type: natural
  Time: golden hour

Design Style:
  Primary: minimalist, modern
  Atmospheric: serene
```

Parameters are for prompt enhancement only, not persisted to database separately.

## AI Generation

Real AI-powered content generation using multiple services:

### Services
- **OpenAI GPT-4o**: Prompt refinement and enhancement (graceful fallback if quota exceeded)
- **Hugging Face**: Image generation with multi-model fallback (FLUX.1-schnell, SDXL, SD 1.5)
- **Zoo.dev CAD API**: CAD/STL file generation (experimental)

### API Endpoints
- `GET /api/health` - Health check endpoint
- `POST /api/generate` - AI content generation
  - Request body: `{ prompt, mode: "Image"|"Video"|"3D"|"CAD", category, styles[], colorPalette, budgetLevel, cameraView?, lightingMood?, materials[], spatial? }`
  - Response: `{ success, mode, result?: { base64?, url?, format, refinedPrompt } }`
- `POST /api/animate` - Image-to-video animation (Scenographist "Animate" feature)
  - Request body: `{ imageBase64, animationDescription, duration?, fps? }`
  - Response: `{ success, mode: "Video", result?: { base64, format: "mp4", refinedPrompt } }`
  - Uses FFmpeg zoompan filter for procedural Ken Burns-style animations (zoom, pan effects)
  - Parses description to detect effect type: "zoom in", "zoom out", "pan left", "pan right", or "ken-burns" (default)
  - Note: True AI image-to-video requires dedicated GPU endpoints (Replicate, Runway ML, etc.)
- `POST /api/iterate` - Design iteration/refinement (Scenographist "Reiterate" feature)
  - Request body: `{ projectId, basePrompt, changes, mode?, category?, styles[], budgetLevel? }`
  - Response: `{ success, mode, result, iteration: { basePrompt, changes, timestamp }, version? }`
  - Combines base prompt with change requests for refined generation
  - Automatically creates a ProjectVersion record on success for version tracking

### Environment Variables Required
- `OPENAI_API_KEY` - For GPT-4o prompt refinement
- `HUGGING_FACE_TOKEN` - For image/video generation via HF router
- `ZOO_CAD_API_KEY` - For CAD generation (optional)

### Generation Flow
1. Build combined prompt from user parameters (mode, category, styles, etc.)
2. Refine prompt using GPT-4o (if available)
3. Generate content via appropriate service based on mode
4. Return base64-encoded result or URL

### Features
- Multi-model fallback for image generation
- Proper error handling with retryable status codes (503, 429)
- Rate limiting on generation endpoints (30 req/min)
- Integration with chat message flow for project conversations

## Stripe Integration

- **Subscription Plans**: Concept ($19/mo), Studio ($49/mo), Production ($99/mo)
- **Checkout Flow**: Upgrade button triggers Stripe Checkout session
- **Webhook Route**: `/api/stripe/webhook` - handles payment events (registered before express.json)
- **Products API**: `/api/stripe/products` - lists available subscription products
- **Portal API**: `/api/stripe/portal` - redirects to Stripe billing portal
- **Sync**: stripe-replit-sync manages schema and data synchronization

To create/recreate products: `npx tsx server/seed-products.ts`

## Design System

Colors based on Scenographist brand:
- Primary: Blue (#3B82F6)
- Accent: Teal (#22D3BB)
- Grays: Professional neutral palette
- Full dark mode support

## Development

```bash
npm run dev  # Start development server
```

The app runs on port 5000 with hot reload enabled.
