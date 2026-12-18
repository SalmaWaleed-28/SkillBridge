import { DatabaseSync } from 'node:sqlite';
import { cp, mkdir, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const sourceDb=resolve(process.env.DATABASE_PATH||'./data/skillbridge.sqlite');
const sourceUploads=resolve(process.env.UPLOAD_DIR||'./private_uploads');
const destination=process.argv[2]?resolve(process.argv[2]):null;
if(!destination||destination===dirname(sourceDb)||destination===sourceDb)throw new Error('Pass a new backup directory path, for example: npm run backup -- ./backups/skillbridge-2026-12-18');
await mkdir(destination,{recursive:true});
const db=new DatabaseSync(sourceDb);
db.exec('PRAGMA wal_checkpoint(FULL)');
const backupDb=resolve(destination,'skillbridge.sqlite');
db.exec(`VACUUM INTO '${backupDb.replaceAll("'","''")}'`);
db.close();
try{const entries=await readdir(sourceUploads);if(entries.length){await cp(sourceUploads,resolve(destination,'cvs'),{recursive:true});}}catch(error){if(error.code!=='ENOENT')throw error;}
console.log(`Backup written to ${destination}`);
