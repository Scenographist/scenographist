import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {dirname} from 'node:path';
import {TwitterStrategy as Strategy} from '../server/auth/twitter-strategy.ts';
const require=createRequire(import.meta.url);
// Exercise the alias through the actual retained legacy consumer's resolution.
const parser=require(require.resolve('xmldom',{paths:[dirname(require.resolve('xtraverse'))]}));
test('legacy Twitter error parsing still decodes valid JSON and XML',()=>{
  assert.equal(Strategy.prototype.parseErrorResponse('{"errors":[{"message":"Denied"}]}',401).message,'Denied');
  assert.equal(Strategy.prototype.parseErrorResponse('<errors><error>Denied &amp; retry</error></errors>',401).message,'Denied & retry');
});
test('patched XML dependency refuses multiple document roots',()=>{
  assert.throws(()=>new parser.DOMParser().parseFromString('<one/><two/>','text/xml'),/document|root|hierarchy/i);
});
test('legacy strategy handles malformed and oversized provider errors safely',()=>{
  assert.match(Strategy.prototype.parseErrorResponse('<one/><two/>',401).message,/invalid error response/);
  assert.match(Strategy.prototype.parseErrorResponse('x'.repeat(65537),401).message,/too large/);
});
