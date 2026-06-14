#!/bin/bash
# Deploy the release teacher-bot: repoint the managed-bot config at the new
# script, then stop the old process so the supervisor respawns the new one.
set -e

CFG="$HOME/.config/tlda/config.json"

node -e "
const fs=require('fs');
const c=JSON.parse(fs.readFileSync('$CFG'));
const t=(c.bots||[]).find(b=>b.name==='teacher');
if(!t){console.error('no teacher bot in config'); process.exit(1);}
const old=t.script;
t.script='/Users/skip/work/teacher/teacher-bot.mjs';
fs.writeFileSync('$CFG', JSON.stringify(c,null,2));
console.log('config repointed: '+old+' -> '+t.script);
"

PID=$(cat "$HOME/.config/tlda/teacher.pid" 2>/dev/null || true)
if [ -n "$PID" ]; then
  kill "$PID" 2>/dev/null && echo "stopped old teacher-bot (pid $PID) — supervisor will respawn the release version within a few seconds"
else
  echo "no running teacher-bot pidfile found; supervisor will spawn the release version on its next tick"
fi
