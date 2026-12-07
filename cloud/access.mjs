import {createRemoteJWKSet, jwtVerify} from 'jose';

const keysets=new Map();
function issuerKeys(issuer) {
  if (!keysets.has(issuer)) keysets.set(issuer,createRemoteJWKSet(new URL('/cdn-cgi/access/certs',issuer)));
  return keysets.get(issuer);
}
export async function isAdmin(request,env,keysFor=issuerKeys) {
  const team=env.ACCESS_TEAM_DOMAIN || '';
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) || !env.ACCESS_AUD ||
      !env.ADMIN_HOST || new URL(request.url).host!==env.ADMIN_HOST.toLowerCase()) return false;
  const token=request.headers.get('Cf-Access-Jwt-Assertion');
  const allowed=(env.ADMIN_EMAILS || '').toLowerCase().split(',').map(email=>email.trim()).filter(Boolean);
  if (!token || token.length>16384 || !allowed.length) return false;
  const issuer='https://'+team;
  try {
    const {payload}=await jwtVerify(token,keysFor(issuer),{
      issuer,audience:env.ACCESS_AUD,algorithms:['RS256'],requiredClaims:['exp','iat','sub','email']
    });
    return typeof payload.email==='string' && allowed.includes(payload.email.toLowerCase());
  } catch { return false; }
}
