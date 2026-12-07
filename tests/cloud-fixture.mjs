import {startLocalSite} from '../scripts/local-site.mjs';

const {url,admin,issueAdminToken}=await startLocalSite();
process.stdout.write(JSON.stringify({url,admin,jwt:await issueAdminToken()})+'\n');
