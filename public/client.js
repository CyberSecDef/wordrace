(() => {
    const WS_URL = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;
    const ROUND_TOTAL = 5;
    const connDot = document.getElementById('connDot');
    const connText = document.getElementById('connText');
    const roundNum = document.getElementById('roundNum');
    const wordLenEl = document.getElementById('wordLen');
    const playerCountEl = document.getElementById('playerCount');

    const startWordRow = document.getElementById('startWordRow');
    startWordRow.classList.add('startWord');

    const guessesCol = document.getElementById('guessesCol');
    const alphaRow = document.getElementById('alphaRow');

    const nameInput = document.getElementById('nameInput');
    const saveNameBtn = document.getElementById('saveNameBtn');

    const guessInput = document.getElementById('guessInput');
    const guessBtn = document.getElementById('guessBtn');

    const lbList = document.getElementById('lbList');
    const logInner = document.getElementById('logInner');

    const winnerModal = document.getElementById('winnerModal');
    const closeModal = document.getElementById('closeModal');
    const winnerText = document.getElementById('winnerText');
    const restartTimer = document.getElementById('restartTimer');
    const confettiCanvas = document.getElementById('confettiCanvas');

    // Persistence
    function getSaved(k, def) { try { return JSON.parse(localStorage.getItem(k)) ?? def; } catch { return def; } }
    function setSaved(k, v) { localStorage.setItem(k, JSON.stringify(v)); }
    function getCookie(name) {
        const match = document.cookie.match(new RegExp('(^| )' + name + '=([^;]+)'));
        return match ? decodeURIComponent(match[2]) : null;
    }
    function setCookie(name, value, days = 365) {
        const d = new Date(); d.setTime(d.getTime() + (days * 24 * 60 * 60 * 1000));
        document.cookie = `${name}=${encodeURIComponent(value)}; expires=${d.toUTCString()}; path=/; SameSite=Lax`;
    }

    let ws;
    let wsConnected = false;
    let disconnectAt = null;

    let playerId = getCookie('playerId') || getSaved('playerId') || randUUID();
    setCookie('playerId', playerId);
    setSaved('playerId', playerId);

    let playerName = getSaved('playerName', 'Player');
    nameInput.value = playerName;

    let snapshot = null; // last server snapshot
    let myGuesses = [];  // cached list for current round
    let alphaMap = {};   // letter => 'grey'|'yellow'|'green' (max color seen)
    let currentLength = 4;

    let reconnectTimer;
    let heartbeatTimer;
    let autoRefreshTimer;

    function randUUID() {
        return "uuid-" + Math.random().toString(36).substring(2) + Date.now().toString(36)
    }

    function focusGuessInput() {
        // Try to safely focus the input box
        setTimeout(() => {
            if (guessInput && typeof guessInput.focus === 'function') {
                guessInput.focus();
                guessInput.select(); // optional: highlight existing text
            }
        }, 150); // short delay lets DOM finish rendering
    }


    function connect() {
        ws = new WebSocket(WS_URL);
        setConnStatus(false, 'Connecting…');

        ws.addEventListener('open', () => {
            wsConnected = true;
            disconnectAt = null;
            setConnStatus(true, 'Connected');
            ws.send(JSON.stringify({ type: 'identify', playerId, name: playerName }));
            heartbeatTimer = setInterval(() => {
                if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'heartbeat' }));
            }, 5000);
        });

        ws.addEventListener('message', (ev) => {
            const msg = JSON.parse(ev.data);
            handleMessage(msg);
        });

        ws.addEventListener('close', () => {
            wsConnected = false;
            setConnStatus(false, 'Disconnected');
            if (!disconnectAt) disconnectAt = Date.now();
            // Auto-refresh if broken > 10s
            if (!autoRefreshTimer) {
                autoRefreshTimer = setInterval(() => {
                    if (!wsConnected && disconnectAt && Date.now() - disconnectAt > 10_000) {
                        location.reload();
                    }
                }, 1000);
            }
            scheduleReconnect();
        });

        ws.addEventListener('error', () => {
            wsConnected = false;
            setConnStatus(false, 'Error');
            scheduleReconnect();
        });
    }

    function scheduleReconnect() {
        if (reconnectTimer) return;
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect();
        }, 1000 + Math.random() * 1000);
    }

    function setConnStatus(ok, text) {
        connDot.classList.toggle('online', ok);
        connDot.classList.toggle('offline', !ok);
        connText.textContent = text;
    }

    function handleMessage(msg) {
        switch (msg.type) {
            case 'hello':
                break;
            case 'snapshot':
                snapshot = msg;
                applySnapshot();
                break;
            case 'identified':
                // Ensure local persistence
                playerId = msg.playerId;
                playerName = msg.name;
                setCookie('playerId', playerId);
                setSaved('playerId', playerId);
                setSaved('playerName', playerName);
                break;
            case 'leaderboard':
                renderLeaderboard(msg.players || []);
                break;
            case 'eventLog':
                appendLog(msg.event);
                break;
            case 'guessResult':
                applyGuessResult(msg);
                break;
            case 'guessEcho':
                // tally players count via leaderboard; also show tiny echo line
                appendLog({ ts: Date.now(), message: `${msg.name} guessed ${msg.word.toUpperCase()}` });
                break;
            case 'roundWin':
                appendLog({ ts: Date.now(), message: `${msg.name} won Round ${msg.roundIndex + 1} with "${msg.word.toUpperCase()}"` });
                break;
            case 'gameEnd':
                showWinners(msg.winners || [], msg.delayMs || 15000);
                break;
            case 'roundOver': {
                guessBtn.disabled = true; guessInput.disabled = true;
                // Clear the current input immediately (no more guesses this round)
                guessInput.value = '';

                // Show banner and countdown
                const delay = Math.round((msg.delayMs || 15000) / 1000);
                showRoundBanner(delay);


                // Optional: add an event line
                const rn = (msg.roundIndex ?? 0) + 1;
                const nn = (msg.nextRoundIndex ?? 0) + 1;
                appendLog({ ts: Date.now(), message: `Round ${rn} over. Next round (Round ${nn}) starts in ${delay}s.` });
                break;
            }
            default:
                break;
        }
    }

    function applySnapshot() {
        if (!snapshot) return;
        const r = snapshot.roundIndex ?? 0;
        if (r === 0) {
            winnerModal.classList.add('hidden');
            // Also clear any leftover confetti just in case
            const ctx = confettiCanvas.getContext('2d');
            if (typeof roundCountdownTimer !== 'undefined' && roundCountdownTimer) {
                clearInterval(roundCountdownTimer);
                roundCountdownTimer = null;
            }

            if (ctx) ctx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
        }
        roundNum.textContent = (r + 1);
        currentLength = snapshot.targetLength || (snapshot.lengths ?.[r] ?? 4);
        hideRoundBanner();
        guessBtn.disabled = false; guessInput.disabled = false;
        myGuesses = [];
        guessesCol.innerHTML = '';
        alphaMap = {};
        renderAlpha();
        focusGuessInput();

        wordLenEl.textContent = currentLength;

        // if my current guess length mismatches new round, clear input (per requirement)
        if ((guessInput.value || '').length !== currentLength) {
            guessInput.value = '';
        }

        // Render the start word with its actual match colors provided by the server
        startWordRow.innerHTML = '';
        const startMask = snapshot.startMask || [];
        drawLetterRow(startWordRow, snapshot.startWord, startMask);


        // Rebuild guesses for me from snapshot.guesses[playerId]
        myGuesses = (snapshot.guesses ?.[playerId] || []).slice();
        alphaMap = {};
        guessesCol.innerHTML = '';
        myGuesses.forEach(g => {
            drawLetterRow(appendGuessRow(), g.word, g.mask);
            updateAlphaFromGuess(g.word, g.mask);
        });
        renderAlpha();

        // Ask for candidate word subset for this length
        wsSafeSend({ type: 'requestWordsForLength', length: currentLength });

        // Update players count and leaderboard
        renderLeaderboard(snapshot.players || []);
        renderLogList(snapshot.eventLog || []);
    }

    function colorMask(word, target) {
        // not used for secrecy; left here if needed for local comparisons
        const len = target.length, res = Array(len).fill('grey');
        const counts = {};
        for (let i = 0; i < len; i++) { const t = target[i]; counts[t] = (counts[t] || 0) + 1; }
        for (let i = 0; i < len; i++) { if (word[i] === target[i]) { res[i] = 'green'; counts[word[i]]--; } }
        for (let i = 0; i < len; i++) { if (res[i] === 'green') continue; const g = word[i]; if (counts[g] > 0) { res[i] = 'yellow'; counts[g]--; } }
        return res;
    }

    function drawLetterRow(container, word, mask = []) {
        container.innerHTML = '';
        for (let i = 0; i < word.length; i++) {
            const div = document.createElement('div');
            div.className = 'letter ' + (mask[i] || '');
            div.textContent = word[i];
            container.appendChild(div);
        }
    }

    function appendGuessRow() {
        const row = document.createElement('div');
        row.className = 'letterRow';
        guessesCol.appendChild(row);
        return row;
    }

    function updateAlphaFromGuess(word, mask) {
        for (let i = 0; i < word.length; i++) {
            const ch = word[i];
            const m = mask[i];
            const prev = alphaMap[ch];
            // upgrade color precedence: green > yellow > grey > undefined
            if (!prev || (prev === 'yellow' && m === 'green') || (!prev && m) || (prev === 'grey' && (m === 'yellow' || m === 'green'))) {
                alphaMap[ch] = m;
            }
        }
    }

    function renderAlpha() {
        alphaRow.innerHTML = '';
        const letters = 'abcdefghijklmnopqrstuvwxyz'.split('');
        letters.forEach(ch => {
            const div = document.createElement('div');
            div.className = 'alpha ' + (alphaMap[ch] || '');
            div.textContent = ch;
            alphaRow.appendChild(div);
        });
    }

    function renderLeaderboard(players) {
        playerCountEl.textContent = players.length;
        lbList.innerHTML = '';
        players.forEach(p => {
            const li = document.createElement('li');
            if (p.id === playerId) li.classList.add('me');
            li.textContent = `${p.name} — ${p.score}`;
            lbList.appendChild(li);
        });
    }

    function fmtTs(ts) {
        const d = new Date(ts);
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }

    function appendLog(entry) {
        const div = document.createElement('div');
        div.className = 'line';
        const ts = document.createElement('span');
        ts.className = 'ts';
        ts.textContent = `[${fmtTs(entry.ts)}]`;
        const msg = document.createElement('span');
        msg.textContent = ' ' + entry.message;
        div.appendChild(ts); div.appendChild(msg);
        logInner.appendChild(div);
        logInner.scrollTop = logInner.scrollHeight;
    }

    function renderLogList(list) {
        logInner.innerHTML = '';
        list.forEach(appendLog);
    }

    function applyGuessResult(msg) {
        const { word, mask } = msg;
        myGuesses.push({ word, mask, ts: Date.now() });
        drawLetterRow(appendGuessRow(), word, mask);
        updateAlphaFromGuess(word, mask);
        renderAlpha();
    }

    let roundCountdownTimer = null;

    function showRoundBanner(seconds) {
        if (roundCountdownTimer) { clearInterval(roundCountdownTimer); roundCountdownTimer = null; }
        roundCountdown.textContent = String(seconds);
        roundBanner.classList.remove('hidden');
        roundCountdownTimer = setInterval(() => {
            const s = Math.max(0, (parseInt(roundCountdown.textContent, 10) || 1) - 1);
            roundCountdown.textContent = String(s);
            if (s <= 0) { clearInterval(roundCountdownTimer); roundCountdownTimer = null; }
        }, 1000);
    }

    function hideRoundBanner() {
        if (roundCountdownTimer) { clearInterval(roundCountdownTimer); roundCountdownTimer = null; }
        roundBanner.classList.add('hidden');
    }


    function wsSafeSend(obj) {
        try { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); } catch { }
    }

    // Guess submission
    function submitGuess() {
        const val = (guessInput.value || '').trim().toLowerCase();
        if (!val || !snapshot) return;
        if (val.length !== currentLength) {
            errorToast(`Guess must be ${currentLength} letters.`);
            return;
        }
        wsSafeSend({ type: 'guess', word: val });
        guessInput.value = '';
    }

    guessBtn.addEventListener('click', submitGuess);
    guessInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitGuess();
    });

    // Name saving
    saveNameBtn.addEventListener('click', () => {
        const val = nameInput.value.trim();
        const cleaned = val.slice(0, 16) || 'Player';
        nameInput.value = cleaned;
        playerName = cleaned;
        setSaved('playerName', cleaned);
        setCookie('playerName', cleaned);
        wsSafeSend({ type: 'setName', name: cleaned });
    });

    // Simple toast
    function errorToast(msg) {
        appendLog({ ts: Date.now(), message: msg });
    }

    // Winner modal + confetti
    function showWinners(winners, delayMs) {
        const names = winners.map(w => `${w.name} (${w.score})`);
        winnerText.textContent = names.length ? `Winner${names.length > 1 ? 's' : ''}: ${names.join(', ')}` : 'No winners this time!';
        winnerModal.classList.remove('hidden');
        runConfetti(delayMs);
        // countdown
        let secs = Math.ceil((delayMs || 15000) / 1000);
        restartTimer.textContent = String(secs);
        const t = setInterval(() => {
            secs -= 1;
            restartTimer.textContent = String(Math.max(0, secs));
            if (secs <= 0) clearInterval(t);
        }, 1000);
    }
    closeModal.addEventListener('click', () => winnerModal.classList.add('hidden'));

    function runConfetti(durationMs = 5000) {
        const ctx = confettiCanvas.getContext('2d');
        const W = confettiCanvas.width = confettiCanvas.offsetWidth;
        const H = confettiCanvas.height = confettiCanvas.offsetHeight;
        const pieces = Array.from({ length: 150 }, () => ({
            x: Math.random() * W, y: -10 - Math.random() * H,
            s: 4 + Math.random() * 6, v: 1 + Math.random() * 3, r: Math.random() * Math.PI
        }));
        let start = performance.now();
        function tick(now) {
            const elapsed = now - start;
            ctx.clearRect(0, 0, W, H);
            for (const p of pieces) {
                p.y += p.v; p.x += Math.sin((p.y + p.s) * 0.02);
                p.r += 0.05;
                ctx.save();
                ctx.translate(p.x, p.y); ctx.rotate(p.r);
                ctx.fillStyle = `hsl(${(p.x + p.y) % 360}, 80%, 60%)`;
                ctx.fillRect(-p.s / 2, -p.s / 2, p.s, p.s * 1.4);
                ctx.restore();
                if (p.y > H + 20) { p.y = -20; p.x = Math.random() * W; }
            }
            if (elapsed < durationMs) requestAnimationFrame(tick);
            else ctx.clearRect(0, 0, W, H);
        }
        requestAnimationFrame(tick);
    }

    window.addEventListener('load', focusGuessInput);

    // Kick things off
    connect();
})();
