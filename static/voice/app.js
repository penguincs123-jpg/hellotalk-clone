// HelloVoice Live Client Engine

let ws = null;
let currentUserId = null;
let currentUserRole = 'listener';
let currentUserName = 'User';
let currentUserAvatar = '/static/avatars/madara_avatar.webp';
let isMuted = true;
let isHandRaised = false;

let roomState = {
    id: 'general-voice',
    host_id: null,
    participants: {},
    hand_raises: {}
};

// Web Audio & WebRTC State
let localStream = null;
let audioContext = null;
let analyserNode = null;
let micCheckInterval = null;
let peerConnections = {}; // peer_id -> RTCPeerConnection
const rtcConfig = {
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
};

// Preset Avatars Selection
function selectPreset(url, element) {
    currentUserAvatar = url;
    document.getElementById('modal-avatar-img').src = url;
    document.querySelectorAll('.preset-thumb').forEach(el => el.classList.remove('active'));
    if (element) element.classList.add('active');
}

// Upload Custom Animated Avatar
document.getElementById('avatar-file-input').addEventListener('change', async function(e) {
    const file = e.target.files[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);

    try {
        const res = await fetch('/api/upload', {
            method: 'POST',
            body: formData
        });
        const data = await res.json();
        if (data.url) {
            currentUserAvatar = data.url;
            document.getElementById('modal-avatar-img').src = data.url;
        } else {
            alert('حدث خطأ أثناء رفع الصورة: ' + (data.error || ''));
        }
    } catch (err) {
        console.error('Avatar upload error:', err);
    }
});

// Join Room Handler
function joinRoom() {
    const nameInput = document.getElementById('username-input');
    currentUserName = (nameInput.value || '').trim() || 'صديق الصوت';
    
    document.getElementById('join-modal').classList.add('hidden');
    connectWebSocket();
}

// Connect to WebSocket Server
function connectWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/voice_ws`;
    const urlParams = new URLSearchParams(window.location.search);
    const roomParam = urlParams.get('room') || 'general-voice';
    if (urlParams.get('room')) {
        const titleEl = document.getElementById('room-title');
        if (titleEl) titleEl.textContent = roomParam + ' 🎙️';
    }

    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
        console.log('Connected to HelloVoice Server');
        ws.send(jsonStr({
            action: 'join',
            room_id: roomParam,
            name: currentUserName,
            avatar: currentUserAvatar
        }));
    };

    ws.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);
            handleServerEvent(data);
        } catch (e) {
            console.error('Invalid message from server:', e);
        }
    };

    ws.onclose = () => {
        console.log('Disconnected from server');
    };
}

function jsonStr(obj) {
    return JSON.stringify(obj);
}

// Handle Server Events
function handleServerEvent(data) {
    const event = data.event;

    if (event === 'joined') {
        currentUserId = data.user.id;
        currentUserRole = data.user.role;
        roomState = data.room;
        updateRoleUI();
        renderRoom();
        if (currentUserRole === 'host' || currentUserRole === 'speaker') {
            initAudioStream();
        }
    } else if (event === 'user_joined') {
        roomState.participants[data.user.id] = data.user;
        renderRoom();
        // If we are a speaker/host, initiate WebRTC peer connection
        if ((currentUserRole === 'host' || currentUserRole === 'speaker') && data.user.role in {host:1, speaker:1}) {
            createPeerConnection(data.user.id, true);
        }
    } else if (event === 'user_left') {
        delete roomState.participants[data.user_id];
        delete roomState.hand_raises[data.user_id];
        closePeerConnection(data.user_id);
        renderRoom();
    } else if (event === 'role_changed') {
        const u = roomState.participants[data.user_id];
        if (u) {
            u.role = data.new_role;
            u.muted = data.muted;
        }
        if (data.user_id === currentUserId) {
            currentUserRole = data.new_role;
            isHandRaised = false;
            updateRoleUI();
            if (currentUserRole === 'speaker') {
                initAudioStream();
                showToast('🎉 تهانينا! تمت ترقيتك إلى متحدث، يمكنك فتح المايك الآن.');
            } else if (currentUserRole === 'listener') {
                stopAudioStream();
                showToast('ℹ️ تم إعادتك إلى قائمة المستمعين.');
            }
        }
        renderRoom();
    } else if (event === 'hand_raised') {
        roomState.hand_raises[data.user_id] = data.hand_raise;
        if (data.user_id === currentUserId) {
            isHandRaised = true;
            updateRoleUI();
        }
        updateHostNotification();
        renderHandRequestsModal();
    } else if (event === 'hand_lowered') {
        delete roomState.hand_raises[data.user_id];
        if (data.user_id === currentUserId) {
            isHandRaised = false;
            updateRoleUI();
        }
        updateHostNotification();
        renderHandRequestsModal();
    } else if (event === 'mute_changed') {
        const u = roomState.participants[data.user_id];
        if (u) u.muted = data.muted;
        if (data.user_id === currentUserId) {
            isMuted = data.muted;
            updateMicButtonState();
        }
        renderRoom();
    } else if (event === 'speaking_state') {
        const u = roomState.participants[data.user_id];
        if (u) {
            u.speaking = data.speaking;
            updateSpeakingVisualizer(data.user_id, data.speaking);
        }
    } else if (event === 'chat_message') {
        appendChatMessage(data.message);
    } else if (event === 'reaction') {
        spawnFloatingReaction(data.emoji);
    } else if (event === 'webrtc_signal') {
        handleWebRTCSignal(data.sender_id, data.signal);
    } else if (event === 'error') {
        alert(data.message);
    }
}

// Update Role UI (Buttons visibility & state)
function updateRoleUI() {
    const btnMic = document.getElementById('btn-mic');
    const btnHand = document.getElementById('btn-raise-hand');
    const btnHost = document.getElementById('btn-host-panel');

    if (currentUserRole === 'host') {
        btnMic.classList.remove('disabled');
        btnHand.style.display = 'none';
        btnHost.classList.remove('hidden');
    } else if (currentUserRole === 'speaker') {
        btnMic.classList.remove('disabled');
        btnHand.style.display = 'none';
        btnHost.classList.add('hidden');
    } else {
        // Listener
        btnMic.classList.add('disabled');
        btnHand.style.display = 'flex';
        btnHost.classList.add('hidden');
        if (isHandRaised) {
            btnHand.classList.add('raised');
            document.getElementById('hand-label').textContent = 'تم طلب المايك ✋';
        } else {
            btnHand.classList.remove('raised');
            document.getElementById('hand-label').textContent = 'طلب المايك ✋';
        }
    }
    updateMicButtonState();
}

function updateMicButtonState() {
    const btnMic = document.getElementById('btn-mic');
    const icon = document.getElementById('mic-icon');
    const label = document.getElementById('mic-label');

    if (currentUserRole === 'listener') {
        icon.textContent = '🔇';
        label.textContent = 'المايك مقفل';
        btnMic.classList.remove('active');
        return;
    }

    if (isMuted) {
        icon.textContent = '🔇';
        label.textContent = 'المايك مكتوم';
        btnMic.classList.remove('active');
        if (localStream) {
            localStream.getAudioTracks().forEach(track => track.enabled = false);
        }
    } else {
        icon.textContent = '🎙️';
        label.textContent = 'أنت تتحدث لايف';
        btnMic.classList.add('active');
        if (localStream) {
            localStream.getAudioTracks().forEach(track => track.enabled = true);
        }
    }
}

// Render Room Participants
function renderRoom() {
    const speakersGrid = document.getElementById('speakers-grid');
    const listenersGrid = document.getElementById('listeners-grid');

    speakersGrid.innerHTML = '';
    listenersGrid.innerHTML = '';

    let speakersCount = 0;
    let listenersCount = 0;

    for (const uid in roomState.participants) {
        const u = roomState.participants[uid];
        const isSpeaker = (u.role === 'host' || u.role === 'speaker');

        const card = document.createElement('div');
        card.className = 'user-avatar-card';
        card.id = `user-card-${u.id}`;

        const isSpeakingClass = u.speaking ? 'speaking' : '';
        const isMutedIcon = u.muted ? '🔇' : '🎙️';
        const muteClass = u.muted ? 'muted' : 'unmuted';

        let roleTag = '';
        if (u.role === 'host') roleTag = '<span class="user-role-tag host">المضيف 👑</span>';
        else if (u.role === 'speaker') roleTag = '<span class="user-role-tag speaker">متحدث 🎙️</span>';

        card.innerHTML = `
            <div class="avatar-ring ${isSpeakingClass}" id="ring-${u.id}">
                <img class="user-img" src="${u.avatar}" alt="${u.name}" loading="lazy">
                ${isSpeaker ? `<div class="user-status-indicator ${muteClass}">${isMutedIcon}</div>` : ''}
            </div>
            <span class="user-name-label">${escapeHtml(u.name)}</span>
            ${roleTag}
        `;

        if (currentUserRole === 'host' && u.id !== currentUserId) {
            card.onclick = () => showHostUserActionPrompt(u);
        }

        if (isSpeaker) {
            speakersGrid.appendChild(card);
            speakersCount++;
        } else {
            listenersGrid.appendChild(card);
            listenersCount++;
        }
    }

    document.getElementById('speakers-count').textContent = speakersCount;
    document.getElementById('listeners-count').textContent = listenersCount;
}

function updateSpeakingVisualizer(userId, isSpeaking) {
    const ring = document.getElementById(`ring-${userId}`);
    if (ring) {
        if (isSpeaking) {
            ring.classList.add('speaking');
        } else {
            ring.classList.remove('speaking');
        }
    }
}

// Host Action on Clicking a Speaker
function showHostUserActionPrompt(user) {
    if (user.role === 'speaker') {
        const act = confirm(`هل تريد إنزال المتحدث (${user.name}) إلى المستمعين؟`);
        if (act) {
            ws.send(jsonStr({
                action: 'demote_to_listener',
                target_user_id: user.id
            }));
        }
    }
}

// Toggle Mic
function toggleMic() {
    if (currentUserRole === 'listener') {
        alert('أنت مستمع حالياً. يرجى الضغط على زر "طلب المايك" للصعود إلى المنصة.');
        return;
    }
    isMuted = !isMuted;
    ws.send(jsonStr({
        action: 'toggle_mute',
        muted: isMuted
    }));
    updateMicButtonState();
}

// Raise Hand Handler
function toggleRaiseHand() {
    if (currentUserRole !== 'listener') return;

    if (!isHandRaised) {
        ws.send(jsonStr({ action: 'raise_hand' }));
    } else {
        ws.send(jsonStr({ action: 'lower_hand' }));
    }
}

// Host Hand Raises Notifications
function updateHostNotification() {
    const bar = document.getElementById('host-notification-bar');
    const count = Object.keys(roomState.hand_raises).length;
    document.getElementById('hand-count-num').textContent = count;

    if (currentUserRole === 'host' && count > 0) {
        bar.classList.remove('hidden');
    } else {
        bar.classList.add('hidden');
    }
}

function openHandRaiseModal() {
    document.getElementById('hand-modal').classList.remove('hidden');
    renderHandRequestsModal();
}

function closeHandRaiseModal() {
    document.getElementById('hand-modal').classList.add('hidden');
}

function renderHandRequestsModal() {
    const list = document.getElementById('hand-requests-list');
    list.innerHTML = '';

    const reqs = Object.values(roomState.hand_raises);
    if (reqs.length === 0) {
        list.innerHTML = '<p class="empty-state">لا توجد طلبات تحدث حالياً.</p>';
        return;
    }

    reqs.forEach(req => {
        const card = document.createElement('div');
        card.className = 'hand-req-card';
        card.innerHTML = `
            <div class="hand-req-user">
                <img src="${req.avatar}">
                <span class="hand-req-name">${escapeHtml(req.name)}</span>
            </div>
            <div class="hand-req-actions">
                <button class="btn-accept" onclick="approveHand('${req.id}')">قبول ✅</button>
                <button class="btn-reject" onclick="rejectHand('${req.id}')">رفض ✕</button>
            </div>
        `;
        list.appendChild(card);
    });
}

function approveHand(targetId) {
    ws.send(jsonStr({
        action: 'approve_speaker',
        target_user_id: targetId
    }));
}

function rejectHand(targetId) {
    ws.send(jsonStr({
        action: 'reject_speaker',
        target_user_id: targetId
    }));
}

// Audio Stream & Voice Activity Detection (VAD)
async function initAudioStream() {
    try {
        if (!localStream) {
            localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        }
        
        if (!audioContext) {
            audioContext = new (window.AudioContext || window.webkitAudioContext)();
            const source = audioContext.createMediaStreamSource(localStream);
            analyserNode = audioContext.createAnalyser();
            analyserNode.fftSize = 256;
            source.connect(analyserNode);

            const bufferLength = analyserNode.frequencyBinCount;
            const dataArray = new Uint8Array(bufferLength);
            let wasSpeaking = false;

            if (micCheckInterval) clearInterval(micCheckInterval);
            micCheckInterval = setInterval(() => {
                if (isMuted || !localStream.getAudioTracks()[0].enabled) {
                    if (wasSpeaking) {
                        wasSpeaking = false;
                        ws.send(jsonStr({ action: 'speaking_state', speaking: false }));
                        updateSpeakingVisualizer(currentUserId, false);
                    }
                    return;
                }

                analyserNode.getByteFrequencyData(dataArray);
                let sum = 0;
                for (let i = 0; i < bufferLength; i++) {
                    sum += dataArray[i];
                }
                const average = sum / bufferLength;
                const isSpeakingNow = average > 25; // threshold

                if (isSpeakingNow !== wasSpeaking) {
                    wasSpeaking = isSpeakingNow;
                    ws.send(jsonStr({ action: 'speaking_state', speaking: isSpeakingNow }));
                    updateSpeakingVisualizer(currentUserId, isSpeakingNow);
                }
            }, 150);
        }
    } catch (err) {
        console.warn('Microphone permission not granted or audio error:', err);
    }
}

function stopAudioStream() {
    if (localStream) {
        localStream.getTracks().forEach(track => track.stop());
        localStream = null;
    }
    if (micCheckInterval) {
        clearInterval(micCheckInterval);
        micCheckInterval = null;
    }
    if (audioContext) {
        audioContext.close();
        audioContext = null;
    }
    ws.send(jsonStr({ action: 'speaking_state', speaking: false }));
    updateSpeakingVisualizer(currentUserId, false);
}

// WebRTC P2P Audio Transmission
function createPeerConnection(targetUserId, isInitiator) {
    if (peerConnections[targetUserId]) return;

    const pc = new RTCPeerConnection(rtcConfig);
    peerConnections[targetUserId] = pc;

    if (localStream) {
        localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
    }

    pc.ontrack = (event) => {
        let audioEl = document.getElementById(`audio-peer-${targetUserId}`);
        if (!audioEl) {
            audioEl = document.createElement('audio');
            audioEl.id = `audio-peer-${targetUserId}`;
            audioEl.autoplay = true;
            document.body.appendChild(audioEl);
        }
        audioEl.srcObject = event.streams[0];
    };

    pc.onicecandidate = (event) => {
        if (event.candidate) {
            ws.send(jsonStr({
                action: 'webrtc_signal',
                target_id: targetUserId,
                signal: { type: 'candidate', candidate: event.candidate }
            }));
        }
    };

    if (isInitiator) {
        pc.createOffer().then(offer => pc.setLocalDescription(offer)).then(() => {
            ws.send(jsonStr({
                action: 'webrtc_signal',
                target_id: targetUserId,
                signal: { type: 'offer', sdp: pc.localDescription }
            }));
        });
    }
}

function handleWebRTCSignal(senderId, signal) {
    let pc = peerConnections[senderId];
    if (!pc) {
        createPeerConnection(senderId, false);
        pc = peerConnections[senderId];
    }

    if (signal.type === 'offer') {
        pc.setRemoteDescription(new RTCSessionDescription(signal.sdp)).then(() => {
            return pc.createAnswer();
        }).then(answer => {
            return pc.setLocalDescription(answer);
        }).then(() => {
            ws.send(jsonStr({
                action: 'webrtc_signal',
                target_id: senderId,
                signal: { type: 'answer', sdp: pc.localDescription }
            }));
        });
    } else if (signal.type === 'answer') {
        pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
    } else if (signal.type === 'candidate') {
        pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
    }
}

function closePeerConnection(userId) {
    if (peerConnections[userId]) {
        peerConnections[userId].close();
        delete peerConnections[userId];
    }
    const audioEl = document.getElementById(`audio-peer-${userId}`);
    if (audioEl) audioEl.remove();
}

// Live Chat Drawer
function toggleChat() {
    const drawer = document.getElementById('chat-drawer');
    drawer.classList.toggle('hidden');
    if (!drawer.classList.contains('hidden')) {
        document.getElementById('chat-badge').classList.add('hidden');
        document.getElementById('chat-badge').textContent = '0';
    }
}

function sendChatMessage(e) {
    e.preventDefault();
    const input = document.getElementById('chat-input');
    const text = (input.value || '').trim();
    if (!text) return;

    ws.send(jsonStr({
        action: 'chat_message',
        text: text
    }));
    input.value = '';
}

function appendChatMessage(msg) {
    const container = document.getElementById('chat-messages');
    const row = document.createElement('div');
    row.className = 'chat-msg-row';
    row.innerHTML = `
        <img class="chat-avatar" src="${msg.avatar}">
        <div class="chat-bubble">
            <div class="chat-sender">
                <span>${escapeHtml(msg.name)}</span>
                <span class="chat-time">${msg.time}</span>
            </div>
            <div class="chat-text">${escapeHtml(msg.text)}</div>
        </div>
    `;
    container.appendChild(row);
    container.scrollTop = container.scrollHeight;

    const drawer = document.getElementById('chat-drawer');
    if (drawer.classList.contains('hidden')) {
        const badge = document.getElementById('chat-badge');
        badge.classList.remove('hidden');
        badge.textContent = parseInt(badge.textContent || 0) + 1;
    }
}

// Floating Reactions
function sendReaction(emoji) {
    ws.send(jsonStr({
        action: 'reaction',
        emoji: emoji
    }));
    spawnFloatingReaction(emoji);
}

function spawnFloatingReaction(emoji) {
    const stream = document.getElementById('reactions-container');
    const el = document.createElement('div');
    el.className = 'floating-reaction';
    el.textContent = emoji;
    el.style.left = `${Math.random() * 30}px`;
    stream.appendChild(el);
    setTimeout(() => el.remove(), 2500);
}

// Helpers
function escapeHtml(str) {
    return (str || '').replace(/[&<>"']/g, function(m) {
        return {
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        }[m];
    });
}

function showToast(text) {
    const toast = document.createElement('div');
    toast.style.position = 'fixed';
    toast.style.top = '80px';
    toast.style.left = '50%';
    toast.style.transform = 'translateX(-50%)';
    toast.style.background = 'rgba(16, 185, 129, 0.95)';
    toast.style.color = '#fff';
    toast.style.padding = '10px 20px';
    toast.style.borderRadius = '12px';
    toast.style.fontWeight = '700';
    toast.style.zIndex = '9999';
    toast.style.boxShadow = '0 4px 15px rgba(0,0,0,0.3)';
    toast.textContent = text;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 3500);
}

function showShareInfo() {
    alert(`رابط الغرفة: ${window.location.href}\nيمكن لأي شخص الانضمام معك على نفس الشبكة!`);
}

function leaveRoom() {
    if (confirm('هل تريد مغادرة الغرفة الصوتية؟')) {
        location.reload();
    }
}
