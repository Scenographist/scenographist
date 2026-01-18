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
- **Storage**: In-memory (MemStorage)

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
└── index.ts
shared/
└── schema.ts            # TypeScript types and schemas
```

## Routes

- `/dashboard` - Overview with stats, quick actions, and recent projects
- `/projects` - Full project list with search/filter
- `/projects/new` - Multi-step project creation wizard
- `/projects/:id` - Project detail with chat interface

## Chat Types

1. **Concept** - Unlimited image renders, basic video, limited CAD
2. **Studio** - High-fidelity images, unlimited SD video, full CAD
3. **Production** - Team collaboration, custom features, priority support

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
