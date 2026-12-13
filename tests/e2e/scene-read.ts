// #459: a scene read is checked before anything compares it. A refused or
// foreign response used to be cast to Scene and surfaced later as
// "objects is undefined", with nothing to say why.
import type { Scene } from '../../shared/scene';

/** The part of Playwright's APIResponse this needs; injected responses match it. */
export interface SceneResponse {
  status(): number;
  headers(): Record<string, string>;
  json(): Promise<unknown>;
}

// The category and, at most, a status code or a JS type name. Never a response
// body, a header value or an id: the content type is reported as one of three
// fixed words, not as the text the server sent.
const refuse = (category: string): never => { throw new Error(`scene read failed: ${category}`); };

/** Returns the scene only if the response is a 200 JSON scene with this id and an objects array. */
export async function checkedScene(response: SceneResponse, sceneId: string): Promise<Scene> {
  const status = response.status();
  if (status === 401) refuse('unauthorized (HTTP 401)');
  if (status === 429) refuse('rate limited (HTTP 429)');
  if (status !== 200) refuse(`unexpected status (HTTP ${status})`);
  const mediaType = (response.headers()['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') refuse(`not JSON (${mediaType === '' ? 'no content type' : mediaType === 'text/html' ? 'an HTML response' : 'another content type'})`);
  const body = await response.json().catch(() => refuse('undecodable JSON'));
  if (typeof body !== 'object' || body === null || Array.isArray(body)) refuse('not a scene (the response is not an object)');
  const scene = body as { id?: unknown; objects?: unknown };
  if (scene.id !== sceneId) refuse('wrong scene (the response is for a different scene id)');
  if (!Array.isArray(scene.objects)) refuse(`objects missing (objects is ${typeof scene.objects}, not an array)`);
  return body as Scene;
}
