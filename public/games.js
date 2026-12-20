/* Built-in games. Each entry mounts into a container and returns a cleanup
   function so switching tabs or closing the game stops its timers. */

function storeGet(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

function storeSet(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage is optional */
  }
}

const ARROWS = {
  arrowup: { x: 0, y: -1 },
  w: { x: 0, y: -1 },
  arrowdown: { x: 0, y: 1 },
  s: { x: 0, y: 1 },
  arrowleft: { x: -1, y: 0 },
  a: { x: -1, y: 0 },
  arrowright: { x: 1, y: 0 },
  d: { x: 1, y: 0 },
};

/* ------------------------------------------------------------------- snake */

function mountSnake(root) {
  root.innerHTML = `
    <div class="game-pad">
      <div class="game-hud">
        <span>Score <b data-score>0</b></span>
        <span>Best <b data-best>0</b></span>
        <button class="button small ghost" type="button" data-restart>Restart</button>
      </div>
      <canvas class="game-canvas" width="360" height="360" aria-label="Snake board"></canvas>
      <p class="hint small">Arrow keys or WASD · eat the orange squares</p>
    </div>`;

  const canvas = root.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const scoreEl = root.querySelector('[data-score]');
  const bestEl = root.querySelector('[data-best]');
  const CELLS = 18;
  const CELL = canvas.width / CELLS;
  const BEST_KEY = 'browser.game.snake.best';

  let snake;
  let direction;
  let food;
  let score = 0;
  let best = Number(storeGet(BEST_KEY, 0)) || 0;
  let over = false;
  let timer = null;

  bestEl.textContent = best;

  function placeFood() {
    do {
      food = { x: Math.floor(Math.random() * CELLS), y: Math.floor(Math.random() * CELLS) };
    } while (snake.some((segment) => segment.x === food.x && segment.y === food.y));
  }

  function draw() {
    ctx.fillStyle = '#0d1219';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#141d29';
    for (let y = 0; y < CELLS; y += 1) {
      for (let x = 0; x < CELLS; x += 1) {
        if ((x + y) % 2 === 0) ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
      }
    }
    ctx.fillStyle = '#f97316';
    ctx.fillRect(food.x * CELL + 3, food.y * CELL + 3, CELL - 6, CELL - 6);
    snake.forEach((segment, index) => {
      ctx.fillStyle = index === 0 ? '#4ade80' : '#22c55e';
      ctx.fillRect(segment.x * CELL + 2, segment.y * CELL + 2, CELL - 4, CELL - 4);
    });
    if (over) {
      ctx.fillStyle = 'rgba(8, 11, 16, 0.8)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#e8edf5';
      ctx.font = '600 26px system-ui, sans-serif';
      ctx.fillText('Game over', canvas.width / 2, 164);
      ctx.fillStyle = '#9aa6b6';
      ctx.font = '14px system-ui, sans-serif';
      ctx.fillText(`Score ${score} — press Restart`, canvas.width / 2, 192);
    }
  }

  function end() {
    over = true;
    if (score > best) {
      best = score;
      storeSet(BEST_KEY, best);
      bestEl.textContent = best;
    }
    draw();
  }

  function step() {
    if (over) return;
    const head = {
      x: (snake[0].x + direction.x + CELLS) % CELLS,
      y: (snake[0].y + direction.y + CELLS) % CELLS,
    };
    if (snake.some((segment) => segment.x === head.x && segment.y === head.y)) {
      end();
      return;
    }
    snake.unshift(head);
    if (head.x === food.x && head.y === food.y) {
      score += 1;
      scoreEl.textContent = String(score);
      placeFood();
    } else {
      snake.pop();
    }
    draw();
  }

  function reset() {
    snake = [{ x: 9, y: 9 }, { x: 8, y: 9 }, { x: 7, y: 9 }];
    direction = { x: 1, y: 0 };
    score = 0;
    over = false;
    scoreEl.textContent = '0';
    placeFood();
    draw();
  }

  const onKey = (event) => {
    const next = ARROWS[event.key.toLowerCase()];
    if (!next) return;
    event.preventDefault();
    if (next.x === -direction.x && next.y === -direction.y) return;
    direction = next;
  };

  document.addEventListener('keydown', onKey);
  root.querySelector('[data-restart]').addEventListener('click', reset);
  reset();
  timer = setInterval(() => {
    if (root.offsetParent === null) return;
    step();
  }, 115);

  return () => {
    clearInterval(timer);
    document.removeEventListener('keydown', onKey);
  };
}

/* -------------------------------------------------------------------- 2048 */

function mount2048(root) {
  root.innerHTML = `
    <div class="game-pad">
      <div class="game-hud">
        <span>Score <b data-score>0</b></span>
        <span>Best <b data-best>0</b></span>
        <button class="button small ghost" type="button" data-restart>New game</button>
      </div>
      <div class="g2048" data-board></div>
      <p class="hint small" data-status>Slide tiles with the arrow keys.</p>
    </div>`;

  const board = root.querySelector('[data-board]');
  const scoreEl = root.querySelector('[data-score]');
  const bestEl = root.querySelector('[data-best]');
  const statusEl = root.querySelector('[data-status]');
  const SIZE = 4;
  const BEST_KEY = 'browser.game.2048.best';

  let grid;
  let score = 0;
  let best = Number(storeGet(BEST_KEY, 0)) || 0;
  let over = false;

  bestEl.textContent = best;

  function blank() {
    return Array.from({ length: SIZE }, () => Array(SIZE).fill(0));
  }

  function spawn() {
    const empty = [];
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        if (!grid[y][x]) empty.push([x, y]);
      }
    }
    if (!empty.length) return;
    const [x, y] = empty[Math.floor(Math.random() * empty.length)];
    grid[y][x] = Math.random() < 0.9 ? 2 : 4;
  }

  function render() {
    board.replaceChildren();
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const cell = document.createElement('div');
        cell.className = 'g2048-cell';
        const value = grid[y][x];
        if (value) {
          cell.textContent = String(value);
          cell.dataset.v = value > 2048 ? 'super' : String(value);
        }
        board.appendChild(cell);
      }
    }
    scoreEl.textContent = String(score);
    if (score > best) {
      best = score;
      storeSet(BEST_KEY, best);
      bestEl.textContent = String(best);
    }
    status();
  }

  function status() {
    if (over) {
      statusEl.textContent = 'No moves left — start a new game.';
    } else if (grid.some((row) => row.some((value) => value >= 2048))) {
      statusEl.textContent = '2048 reached — keep going!';
    } else {
      statusEl.textContent = 'Slide tiles with the arrow keys.';
    }
  }

  function slide(line) {
    const values = line.filter((value) => value);
    const out = [];
    let gained = 0;
    for (let i = 0; i < values.length; i += 1) {
      if (values[i] === values[i + 1]) {
        const merged = values[i] * 2;
        out.push(merged);
        gained += merged;
        i += 1;
      } else {
        out.push(values[i]);
      }
    }
    while (out.length < SIZE) out.push(0);
    return { out, gained };
  }

  function canMove() {
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const value = grid[y][x];
        if (!value) return true;
        if (x + 1 < SIZE && grid[y][x + 1] === value) return true;
        if (y + 1 < SIZE && grid[y + 1][x] === value) return true;
      }
    }
    return false;
  }

  function move(dx, dy) {
    if (over) return;
    let changed = false;
    let gained = 0;
    for (let i = 0; i < SIZE; i += 1) {
      const cells = [];
      for (let j = 0; j < SIZE; j += 1) {
        if (dx === 1) cells.push(grid[i][SIZE - 1 - j]);
        else if (dx === -1) cells.push(grid[i][j]);
        else if (dy === 1) cells.push(grid[SIZE - 1 - j][i]);
        else cells.push(grid[j][i]);
      }
      const result = slide(cells);
      gained += result.gained;
      if (result.out.join(',') !== cells.join(',')) changed = true;
      for (let j = 0; j < SIZE; j += 1) {
        if (dx === 1) grid[i][SIZE - 1 - j] = result.out[j];
        else if (dx === -1) grid[i][j] = result.out[j];
        else if (dy === 1) grid[SIZE - 1 - j][i] = result.out[j];
        else grid[j][i] = result.out[j];
      }
    }
    if (changed) {
      score += gained;
      spawn();
      render();
    }
    if (!canMove()) {
      over = true;
      status();
    }
  }

  function reset() {
    grid = blank();
    score = 0;
    over = false;
    spawn();
    spawn();
    render();
  }

  const onKey = (event) => {
    const key = event.key;
    if (key === 'ArrowUp') move(0, -1);
    else if (key === 'ArrowDown') move(0, 1);
    else if (key === 'ArrowLeft') move(-1, 0);
    else if (key === 'ArrowRight') move(1, 0);
    else return;
    event.preventDefault();
  };

  document.addEventListener('keydown', onKey);
  root.querySelector('[data-restart]').addEventListener('click', reset);
  reset();

  return () => document.removeEventListener('keydown', onKey);
}

/* ---------------------------------------------------------------- breakout */

function mountBreakout(root) {
  root.innerHTML = `
    <div class="game-pad">
      <div class="game-hud">
        <span>Score <b data-score>0</b></span>
        <span>Lives <b data-lives>3</b></span>
        <button class="button small ghost" type="button" data-restart>Restart</button>
      </div>
      <canvas class="game-canvas" width="360" height="420" aria-label="Breakout board"></canvas>
      <p class="hint small">Move the paddle with the mouse or ← →</p>
    </div>`;

  const canvas = root.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const scoreEl = root.querySelector('[data-score]');
  const livesEl = root.querySelector('[data-lives]');
  const W = canvas.width;
  const H = canvas.height;

  let paddle;
  let ball;
  let bricks;
  let score = 0;
  let lives = 3;
  let running = true;
  let message = '';
  let timer = null;

  function resetBall() {
    ball = { x: W / 2, y: H - 54, r: 6, vx: Math.random() > 0.5 ? 3.2 : -3.2, vy: -3.6 };
  }

  function reset() {
    paddle = { w: 76, h: 10, x: (W - 76) / 2, y: H - 26 };
    bricks = [];
    const cols = 7;
    const rows = 4;
    const bw = 42;
    const bh = 14;
    const gap = 6;
    const left = (W - (cols * bw + (cols - 1) * gap)) / 2;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        bricks.push({ x: left + c * (bw + gap), y: 44 + r * (bh + gap), w: bw, h: bh, row: r, alive: true });
      }
    }
    score = 0;
    lives = 3;
    running = true;
    message = '';
    resetBall();
    updateHud();
    draw();
  }

  function updateHud() {
    scoreEl.textContent = String(score);
    livesEl.textContent = String(lives);
  }

  function draw() {
    ctx.fillStyle = '#0d1219';
    ctx.fillRect(0, 0, W, H);
    const colors = ['#3b82f6', '#22c55e', '#f59e0b', '#ec4899'];
    for (const brick of bricks) {
      if (!brick.alive) continue;
      ctx.fillStyle = colors[brick.row % colors.length];
      ctx.fillRect(brick.x, brick.y, brick.w, brick.h);
    }
    ctx.fillStyle = '#e8edf5';
    ctx.fillRect(paddle.x, paddle.y, paddle.w, paddle.h);
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    if (!running) {
      ctx.fillStyle = 'rgba(8, 11, 16, 0.8)';
      ctx.fillRect(0, 0, W, H);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#e8edf5';
      ctx.font = '600 24px system-ui, sans-serif';
      ctx.fillText(message || 'Game over', W / 2, H / 2 - 8);
      ctx.fillStyle = '#9aa6b6';
      ctx.font = '14px system-ui, sans-serif';
      ctx.fillText('Press Restart to play again', W / 2, H / 2 + 20);
    }
  }

  function step() {
    if (!running) return;
    ball.x += ball.vx;
    ball.y += ball.vy;

    if (ball.x < ball.r || ball.x > W - ball.r) {
      ball.vx *= -1;
      ball.x = Math.min(W - ball.r, Math.max(ball.r, ball.x));
    }
    if (ball.y < ball.r) {
      ball.vy *= -1;
      ball.y = ball.r;
    }

    if (ball.y > H + 20) {
      lives -= 1;
      updateHud();
      if (lives <= 0) {
        running = false;
        message = 'Game over';
      } else {
        resetBall();
      }
    }

    if (
      ball.vy > 0 &&
      ball.y > paddle.y - ball.r &&
      ball.y < paddle.y + paddle.h &&
      ball.x > paddle.x - ball.r &&
      ball.x < paddle.x + paddle.w + ball.r
    ) {
      const hit = (ball.x - (paddle.x + paddle.w / 2)) / (paddle.w / 2);
      ball.vy = -Math.abs(ball.vy);
      ball.vx = Math.max(-5.5, Math.min(5.5, hit * 5));
      ball.y = paddle.y - ball.r;
    }

    for (const brick of bricks) {
      if (!brick.alive) continue;
      if (
        ball.x > brick.x - ball.r &&
        ball.x < brick.x + brick.w + ball.r &&
        ball.y > brick.y - ball.r &&
        ball.y < brick.y + brick.h + ball.r
      ) {
        brick.alive = false;
        ball.vy *= -1;
        score += 10;
        updateHud();
        break;
      }
    }

    if (bricks.every((brick) => !brick.alive)) {
      running = false;
      message = 'Board cleared!';
    }

    draw();
  }

  const onKey = (event) => {
    const key = event.key.toLowerCase();
    if (key !== 'arrowleft' && key !== 'arrowright' && key !== 'a' && key !== 'd') return;
    event.preventDefault();
    const delta = key === 'arrowleft' || key === 'a' ? -28 : 28;
    paddle.x = Math.max(0, Math.min(W - paddle.w, paddle.x + delta));
    if (!running) return;
    ball.x = Math.max(ball.r, Math.min(W - ball.r, ball.x + delta * 0.6));
    draw();
  };

  const onMove = (event) => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width) return;
    const scale = W / rect.width;
    paddle.x = Math.max(0, Math.min(W - paddle.w, (event.clientX - rect.left) * scale - paddle.w / 2));
    if (!running) return;
  };

  document.addEventListener('keydown', onKey);
  canvas.addEventListener('mousemove', onMove);
  root.querySelector('[data-restart]').addEventListener('click', reset);
  reset();
  timer = setInterval(() => {
    if (root.offsetParent === null) return;
    step();
  }, 16);

  return () => {
    clearInterval(timer);
    document.removeEventListener('keydown', onKey);
    canvas.removeEventListener('mousemove', onMove);
  };
}

/* ------------------------------------------------------------------ memory */

function mountMemory(root) {
  root.innerHTML = `
    <div class="game-pad">
      <div class="game-hud">
        <span>Moves <b data-moves>0</b></span>
        <span>Pairs <b data-pairs>0</b>/8</span>
        <button class="button small ghost" type="button" data-restart>Restart</button>
      </div>
      <div class="memory-grid" data-grid></div>
      <p class="hint small" data-status>Find all eight pairs.</p>
    </div>`;

  const gridEl = root.querySelector('[data-grid]');
  const movesEl = root.querySelector('[data-moves]');
  const pairsEl = root.querySelector('[data-pairs]');
  const statusEl = root.querySelector('[data-status]');
  const EMOJI = ['🎮', '👾', '🚀', '🍕', '🐙', '⚡', '🌵', '🎧'];

  let cards;
  let flipped;
  let moves;
  let matched;
  let lock;

  function shuffle(list) {
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  }

  function render() {
    gridEl.replaceChildren();
    cards.forEach((card, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className =
        'memory-card' + (card.matched ? ' is-matched' : '') + (flipped.includes(index) ? ' is-flipped' : '');
      button.textContent = card.emoji;
      button.setAttribute('aria-label', 'Memory card');
      button.addEventListener('click', () => flip(index));
      gridEl.appendChild(button);
    });
    movesEl.textContent = String(moves);
    pairsEl.textContent = String(matched);
  }

  function flip(index) {
    if (lock || flipped.includes(index) || cards[index].matched) return;
    flipped.push(index);
    render();
    if (flipped.length < 2) return;

    moves += 1;
    const [a, b] = flipped;
    if (cards[a].emoji === cards[b].emoji) {
      cards[a].matched = true;
      cards[b].matched = true;
      matched += 1;
      flipped = [];
      render();
      if (matched === EMOJI.length) statusEl.textContent = `All pairs found in ${moves} moves — nice.`;
    } else {
      lock = true;
      setTimeout(() => {
        flipped = [];
        lock = false;
        render();
      }, 650);
    }
    movesEl.textContent = String(moves);
  }

  function reset() {
    cards = shuffle([...EMOJI, ...EMOJI].map((emoji) => ({ emoji, matched: false })));
    flipped = [];
    moves = 0;
    matched = 0;
    lock = false;
    statusEl.textContent = 'Find all eight pairs.';
    render();
  }

  root.querySelector('[data-restart]').addEventListener('click', reset);
  reset();
  return () => {};
}

/* ------------------------------------------------------------------ export */

export const GAME_ORDER = ['snake', '2048', 'breakout', 'memory'];

export const GAMES = {
  snake: {
    title: 'Snake',
    blurb: 'Eat, grow, never bite yourself.',
    emoji: '🐍',
    mount: mountSnake,
  },
  '2048': {
    title: '2048',
    blurb: 'Slide tiles and merge up to 2048.',
    emoji: '🔢',
    mount: mount2048,
  },
  breakout: {
    title: 'Breakout',
    blurb: 'Clear every brick without losing the ball.',
    emoji: '🧱',
    mount: mountBreakout,
  },
  memory: {
    title: 'Memory',
    blurb: 'Flip cards and match all eight pairs.',
    emoji: '🃏',
    mount: mountMemory,
  },
};
