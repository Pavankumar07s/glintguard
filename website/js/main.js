// Which scene lives where. Each module loads when its section comes near; one that fails leaves the others alone.
import { scene, start, E } from './engine.js';

scene('top', () => import('./scenes/top.js'));
scene('walk', () => import('./scenes/walk.js'));
scene('how', () => import('./scenes/how.js'));
scene('scan', () => import('./scenes/scan.js'));
scene('room', () => import('./scenes/room.js'));
scene('try', () => import('./scenes/try.js'));
scene('features', () => import('./scenes/features.js'));
scene('found', () => import('./scenes/found.js'));
scene('results', () => import('./scenes/results.js'));
scene('faq', () => import('./scenes/faq.js'));
scene('get', () => import('./scenes/get.js'));

start();
if (/[?&]debug/.test(location.search)) window.gg = E;
