#!/usr/bin/env node
// Non-interactive device install (the guided version is `studio-pro-mcp setup`).
//
//   node scripts/install-device.js [--profile <dir>] [--uninstall]
import { existsSync } from 'node:fs';
import { studioOneProfiles, mailboxDir } from '../src/paths.js';
import { installDevice, uninstallDevice, deviceStatus } from '../src/setup/device.js';

const argv = process.argv.slice(2);
const flag = (f) => argv.includes(f);
const opt = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : null);

const profile = opt('--profile') || studioOneProfiles()[0];
if (!profile || !existsSync(profile)) {
  console.error('Could not find a Studio One user profile. Pass --profile "<…/PreSonus/Studio One 5>".');
  process.exit(1);
}

if (flag('--uninstall')) {
  console.log(`Removed ${uninstallDevice(profile)}. Also remove "MCP Bridge" from Studio One's External Devices.`);
  process.exit(0);
}

if (flag('--allow-eval')) { console.error('eval is disabled in this build'); process.exit(1); }
const previous=deviceStatus(profile);
if ((previous.installed || previous.editTasks.installed) && !previous.current && !flag('--replace-device')) {
  console.error('Existing device or extension found. Back up both before using --replace-device.');
  process.exit(1);
}
const { target, editTasks } = installDevice({ profile });
console.log(`Installed bridge device → ${target}`);
console.log(`Installed edit tasks → ${editTasks}`);
console.log(`Mailbox → ${mailboxDir}`);
console.log('Next: restart Studio One, then Studio One → Preferences… (Mac) or Options (Windows) → External Devices → Add… → studio-one-mcp → MCP Bridge, Studio Pro 8: Receive From and Send To can be None.');
