import { stdin, stdout } from "node:process";
import { createPool } from "../server/db";
import { loadConfig } from "../server/config";
import { runMigrations } from "../server/migrate";
import { provisionFirstAdmin, recoverAdminPassword } from "../server/auth";

async function readPassword(): Promise<string> {
  if (stdin.isTTY && typeof stdin.setRawMode === "function") {
    stdout.write("Password (12-128 characters): ");
    stdin.setEncoding("utf8");stdin.setRawMode(true);stdin.resume();
    return new Promise((resolve,reject)=>{
      let value="";
      const finish=()=>{stdin.off("data",read);stdin.setRawMode(false);stdin.pause();stdout.write("\n");resolve(value);};
      const read=(chunk:string)=>{for(const character of chunk){if(character==="\r"||character==="\n"){finish();return;}if(character==="\u0003"){stdin.off("data",read);stdin.setRawMode(false);reject(new Error("Cancelled."));return;}if(character==="\b"||character==="\u007f")value=value.slice(0,-1);else value+=character;}};
      stdin.on("data",read);
    });
  }
  stdin.setEncoding("utf8");let value="";for await(const chunk of stdin)value+=chunk;return value.replace(/[\r\n]+$/g,"");
}

async function main() {
  const [action,username,displayName,...extra]=process.argv.slice(2);
  if(extra.length || !username || !["create-admin","reset-admin"].includes(action??"")) throw new Error("Usage: manage-users <create-admin USERNAME DISPLAY_NAME | reset-admin USERNAME>; provide password through stdin.");
  if(action==="create-admin" && !displayName) throw new Error("create-admin requires a display name.");
  if(action==="reset-admin" && displayName) throw new Error("reset-admin accepts only a username.");
  const password=await readPassword();
  const pool=createPool(loadConfig().databaseUrl);
  try { await runMigrations(pool);const user=action==="create-admin"?await provisionFirstAdmin(pool,{username,displayName:displayName!,password}):await recoverAdminPassword(pool,username,password);stdout.write(`${user.username} (${user.role}) is ready.\n`); }
  finally { await pool.end(); }
}

main().catch(error=>{process.stderr.write(`${error instanceof Error?error.message:"User management failed."}\n`);process.exitCode=1;});
