import { startLAN } from './gateway.js';
startLAN(process.argv[2] || process.env.LAN_IP);
