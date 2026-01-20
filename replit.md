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
