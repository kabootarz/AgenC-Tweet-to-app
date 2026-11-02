// Create a job card by hand (for testing without the X bot): npm run new-job
import { loadConfig } from "../src/config.js";
import { openDb } from "../src/db.js";

const config = loadConfig();
const db = openDb(config.dataDir);
const job = db.createJob({ id: db.newJobId() });
console.log(`${config.publicUrl}/j/${job.id}`);
