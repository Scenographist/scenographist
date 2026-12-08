interface ApiContext {
  request: Request;
  env: {
    SCENOGRAPHIST_API: {
      fetch(request: Request): Promise<Response>;
    };
  };
}

export function onRequest({ request, env }: ApiContext): Promise<Response> {
  return env.SCENOGRAPHIST_API.fetch(request);
}
