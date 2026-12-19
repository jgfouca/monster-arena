import { loadData } from './data.js';
import { Game } from './game.js';

const overlay = document.getElementById('overlay');
try {
  const data = await loadData();
  const game = new Game(data);
  window.game = game; // handy for debugging in the console
  game.showOverlay(
    'MONSTER ARENA',
    `<p>Survive increasingly brutal rounds. Clear them fast and take less damage to earn more cash for the shop.</p>
     <table class="keys">
       <tr><td>WASD</td><td>Move</td></tr><tr><td>Mouse</td><td>Look / Fire (hold for auto guns)</td></tr>
       <tr><td>M</td><td>Toggle music</td></tr><tr><td>Space</td><td>Jump (crates can be climbed)</td></tr><tr><td>R</td><td>Reload</td></tr>
       <tr><td>Right click / G</td><td>Throw grenade</td></tr><tr><td>H / V</td><td>Heal / Stim</td></tr><tr><td>Esc</td><td>Pause</td></tr>
     </table><p>Headshots deal double damage.</p>`,
    'Start',
    () => game.startRound(),
  );
} catch (err) {
  overlay.hidden = false;
  overlay.innerHTML = `<div class="panel"><h1>Failed to start</h1><pre>${err.stack || err}</pre><p>Serve this folder over HTTP (npm start) instead of opening the file directly.</p></div>`;
  console.error(err);
}
