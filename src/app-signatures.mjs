import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const helloProof = (token, nonce) => createHmac('sha256', token).update(nonce).digest('hex');
const canonical = (url, q = url.searchParams) => url.pathname + (q.size ? '?' + q.toString() : '');

// Only these read-only byte streams may be opened without a request header.
export function resourceSigner(now = Date.now) {
  const key = randomBytes(32);
  const allowed = /^(?:\/api\/workbench\/events|\/wb\/bot-yunying(?:-body|-shades)?\.svg|\/api\/(?:file\/[\w-]+|cover\/job-[\w-]+|shot\/job-[\w-]+\/[\w-]+\/\d+)|\/api\/wb\/assets\/thumb\?id=[a-f0-9-]{36})$/;
  const reviewVideo = /^\/api\/wb\/review\/video\?projectId=[\w-]{1,128}&v=[1-9]\d*&hash=[a-f0-9]{64}$/;
  const canSign = resource => allowed.test(resource) || reviewVideo.test(resource);
  const mac = (resource, exp) => createHmac('sha256', key).update(`${exp}\n${resource}`).digest('hex');
  return {
    sign(input) {
      if (typeof input !== 'string' || !/^\/(?!\/)/.test(input) || /[\\#\x00-\x1f]/.test(input)) throw Error('不能为这个资源签名');
      const url = new URL(input, 'http://localhost');
      const resource = canonical(url);
      if (!canSign(resource)) throw Error('不能为这个资源签名');
      const exp = now() + 60000;
      return `${resource}${resource.includes('?') ? '&' : '?'}expires=${exp}&sig=${mac(resource, exp)}`;
    },
    accepts(url) {
      const q = new URLSearchParams(url.search), exp = q.get('expires'), sig = q.get('sig');
      if (q.getAll('expires').length !== 1 || q.getAll('sig').length !== 1) return false;
      q.delete('expires'); q.delete('sig');
      const resource = canonical(url, q);
      return canSign(resource) && /^\d+$/.test(exp) && +exp > now() && /^[a-f0-9]{64}$/.test(sig) && timingSafeEqual(Buffer.from(sig), Buffer.from(mac(resource, exp)));
    },
  };
}
