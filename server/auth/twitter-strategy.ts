import {Strategy} from 'passport-twitter';
import {DOMParser} from '@xmldom/xmldom';

/** The retained Express OAuth1 strategy's old xtraverse caller omits the MIME
 * type required by maintained xmldom. Keep OAuth behavior; adapt only errors. */
export class TwitterStrategy extends Strategy {
  parseErrorResponse(body:string,status:number):Error {
    if(Buffer.byteLength(body,'utf8')>64*1024)return new Error('OAuth provider error response is too large');
    try {
      const parsed=JSON.parse(body);
      if(typeof parsed?.errors?.[0]?.message==='string')return new Error(parsed.errors[0].message.slice(0,1000));
    } catch { /* XML errors are also returned by the legacy provider. */ }
    try {
      const document=new DOMParser({onError:()=>{throw new Error('Invalid XML');}}).parseFromString(body,'application/xml');
      const message=document.getElementsByTagName('error')[0]?.textContent;
      if(message)return new Error(message.slice(0,1000));
    } catch { return new Error('OAuth provider returned an invalid error response'); }
    return new Error(`OAuth request failed (${status})`);
  }
}
