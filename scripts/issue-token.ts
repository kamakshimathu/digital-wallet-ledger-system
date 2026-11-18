import 'dotenv/config';
import { issueToken } from '../src/infrastructure/auth.js';

// Run only by a trusted provisioner. Read the secret from environment, never CLI arguments.
const secret = process.env.AUTH_TOKEN_SECRET;
const userId = process.argv[2];
if (!secret || Buffer.byteLength(secret) < 32 || !userId) {
  console.error('Configure AUTH_TOKEN_SECRET (at least 32 bytes) and provide an existing user ID');
  process.exitCode = 1;
} else {
  console.log(issueToken(secret, userId, Math.floor(Date.now() / 1000) + 900));
}
