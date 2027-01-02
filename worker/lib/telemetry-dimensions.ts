/** Closed labels: no route templates, parameters, queries or unknown segments. */
export const ROUTE_GROUPS = ['/api/auth','/api/projects','/api/scenes','/api/generation','/api/assets','/api/exports','/api/review','/api/integrations','/api/mcp','/api/stripe','/api/admin','/api/jobs','/api/health','(unmatched)'] as const;
const groups: Readonly<Record<string,typeof ROUTE_GROUPS[number]>> = {
  auth:'/api/auth',logout:'/api/auth',projects:'/api/projects',chats:'/api/projects',sessions:'/api/projects',tasks:'/api/projects',sprints:'/api/projects',dashboard:'/api/projects',notifications:'/api/projects',
  scenes:'/api/scenes','scene-creations':'/api/scenes',takes:'/api/scenes',commands:'/api/scenes',generate:'/api/generation',iterate:'/api/generation',animate:'/api/generation',breakdowns:'/api/generation',dress:'/api/generation',worlds:'/api/generation',
  assets:'/api/assets','host-files':'/api/assets',exports:'/api/exports','validation-runner':'/api/exports','package-downloads':'/api/exports',review:'/api/review','review-links':'/api/review','package-links':'/api/exports','receipt-verification':'/api/exports',mcp:'/api/mcp',tokens:'/api/integrations',connections:'/api/integrations','live-links':'/api/integrations',stripe:'/api/stripe',usage:'/api/stripe',admin:'/api/admin',jobs:'/api/jobs',health:'/api/health',
};
export function routeGroup(path: string): typeof ROUTE_GROUPS[number] {
  const segment=path.split('/')[2];
  return Object.hasOwn(groups,segment)?groups[segment]:'(unmatched)';
}
const ray=/^(?:[a-fA-F0-9]{16}|[a-fA-F0-9]{32})(?:-[A-Z]{3})?$/;
export function correlationFromRay(value:string|undefined): string {
  return value && ray.test(value)?value:crypto.randomUUID();
}
