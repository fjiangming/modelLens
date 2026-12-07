import {startLocalSite} from './local-site.mjs';

const port=Number(process.argv[2] ?? process.env.MODELLENS_PREVIEW_PORT ?? 8788);
const {admin,url}=await startLocalSite({port,simulateAdmin:true});
console.log('模拟后台 '+admin+'/admin/');
console.log('配套公开页 '+url+'/');
console.log('配置保存在内存中，重启后恢复默认值。');
