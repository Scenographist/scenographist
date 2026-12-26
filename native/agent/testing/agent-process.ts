/** One agent in its own process, for tests that kill it. Reads its settings from FLEET_TEST and prints its log. */
import { Agent } from '../agent';
import { defaultProbes } from '../capabilities';
import { HttpControlPlane } from '../http-client';
import { createLogger } from '../log';
import { fakeProbes } from './harness';

const { config, address, code } = JSON.parse(process.env.FLEET_TEST!);
let agent!: Agent;
agent = new Agent({ config, probes: { ...fakeProbes, digest: defaultProbes.digest }, log: createLogger(line => console.log(line), () => agent.secrets()),
  control: new HttpControlPlane(config.serviceUrl, (url, init) => fetch(address + new URL(url).pathname, init)) });
await agent.start(code);
await agent.run();
