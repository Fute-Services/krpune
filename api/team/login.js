// POST /api/team/login  { pin }  ->  { token, expiresAt }
import { ensureSchema } from '../_lib/db.js';
import { checkPin, issueToken } from '../_lib/auth.js';
import { route, send, jsonBody, clientIp } from '../_lib/http.js';

export default route(['POST'], async (req, res) => {
  await ensureSchema();
  await checkPin(jsonBody(req).pin, clientIp(req));
  send(res, 200, issueToken());
});
