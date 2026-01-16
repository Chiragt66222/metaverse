// client/src/three/Scene.jsx
import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { io } from "socket.io-client";

const SERVER = import.meta.env.VITE_SERVER_URL || "http://localhost:4000";

// default CDN models (used as fallback if you don't provide custom GLTF)
const DEFAULT_AVATAR_GLTF = "/models/RobotExpressive.glb" || "https://cdn.jsdelivr.net/gh/pmndrs/drei-assets@master/avatars/RobotExpressive.glb";
const DEFAULT_CLASSROOM_GLTF = "/models/School.glb" || "https://cdn.jsdelivr.net/gh/mrdoob/three.js@dev/examples/models/gltf/School.glb";

// get ICE servers (includes TURN when VITE_TURN_* env vars are set)
async function getIceServers() {
  const iceServers = [{ urls: "stun:stun.l.google.com:19302" }];
  const turnUrl = import.meta.env.VITE_TURN_URL || "";
  const turnUser = import.meta.env.VITE_TURN_USER || "";
  const turnPass = import.meta.env.VITE_TURN_PASS || "";
  if (turnUrl && turnUser && turnPass) {
    iceServers.push({ urls: turnUrl, username: turnUser, credential: turnPass });
  }
  return iceServers;
}

/* ---------- helpers: stylized procedural avatar (fast & lightweight) ---------- */
function createStylizedAvatar({ color = "#00aaff", scale = 1 } = {}) {
  const g = new THREE.Group();

  const bodyMat = new THREE.MeshStandardMaterial({ color, metalness: 0.05, roughness: 0.7 });
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 1.0, 16), bodyMat);
  cyl.position.y = 0.9;
  cyl.castShadow = true;
  cyl.receiveShadow = true;
  g.add(cyl);

  const topSphere = new THREE.Mesh(new THREE.SphereGeometry(0.45, 16, 12), bodyMat);
  topSphere.position.y = 1.4;
  topSphere.castShadow = true;
  g.add(topSphere);

  const headMat = new THREE.MeshStandardMaterial({ color: 0xfff0e0, roughness: 0.9 });
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.28, 18, 12), headMat);
  head.position.y = 1.95;
  head.castShadow = true;
  g.add(head);

  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x0a0a0a });
  const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 8), eyeMat);
  const eyeR = eyeL.clone();
  eyeL.position.set(-0.09, 1.98, 0.25);
  eyeR.position.set(0.09, 1.98, 0.25);
  g.add(eyeL, eyeR);

  // small chest accent
  const chest = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 8), new THREE.MeshStandardMaterial({ color: lighten(color, -0.08), roughness: 0.7 }));
  chest.position.set(0, 1.55, 0.35);
  chest.scale.set(1, 1, 0.6);
  g.add(chest);

  g.scale.set(scale, scale, scale);
  g.position.y = 0;

  return g;
}

function lighten(hex, amt = 0.08) {
  try {
    const c = new THREE.Color(hex);
    const hsl = {};
    c.getHSL(hsl);
    hsl.l = Math.min(1, Math.max(0, hsl.l + amt));
    const nc = new THREE.Color();
    nc.setHSL(hsl.h, hsl.s, hsl.l);
    return `#${nc.getHexString()}`;
  } catch (e) {
    return hex;
  }
}

/* ---------- Main Scene component ---------- */
export default function Scene({ roomId = "room-1", user = {}, token = "", onLogout = () => {} }) {
  const mountRef = useRef(null);
  const socketRef = useRef(null);
  const avatarRef = useRef({ mesh: null }); // local avatar root
  const peersRef = useRef({}); // peerId -> { mesh, nameplate, targetPos, audioEl, panner }
  const pcMapRef = useRef({}); // peerId -> RTCPeerConnection
  const gltfCacheRef = useRef({}); // url -> gltf
  const localStreamRef = useRef(null);
  const audioCtxRef = useRef(null);

  // UI state
  const [messages, setMessages] = useState([]);
  const [msgText, setMsgText] = useState("");
  const [connectedCount, setConnectedCount] = useState(1);
  const [avatarColor, setAvatarColor] = useState(user?.avatar?.color || "#00aaff");
  const [avatarScale, setAvatarScale] = useState(user?.avatar?.scale || 1);
  const [gltfModelUrl, setGltfModelUrl] = useState(user?.avatar?.gltfModel || DEFAULT_AVATAR_GLTF);
  const [micOn, setMicOn] = useState(false);
  const loaderRef = useRef(new GLTFLoader());

  /* ---------------- Three.js scene initialization ---------------- */
  useEffect(() => {
    if (!mountRef.current) return;
    const mount = mountRef.current;

    // scene, camera, renderer
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x071a2b);
    // expose scene for debugging
    window.__THREE_SCENE__ = scene;

    const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1000);
    camera.position.set(0, 4.2, 8);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    mount.appendChild(renderer.domElement);

    // lights
    const hemi = new THREE.HemisphereLight(0xbfdfff, 0x080820, 0.6);
    scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xffffff, 0.9);
    dir.position.set(-6, 12, 6);
    dir.castShadow = true;
    dir.shadow.mapSize.set(2048, 2048);
    dir.shadow.camera.near = 0.5;
    dir.shadow.camera.far = 80;
    scene.add(dir);
    const amb = new THREE.AmbientLight(0x3b4860, 0.12);
    scene.add(amb);

    // floor + subtle grid
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: 0x27343c, roughness: 1 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
    const grid = new THREE.GridHelper(40, 20, 0x1b2a31, 0x11181d);
    grid.material.opacity = 0.12;
    grid.material.transparent = true;
    scene.add(grid);

    // simple classroom (walls, blackboard, podium)
    const roomWidth = 24,
      roomDepth = 14,
      roomHeight = 6;
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x0e1a22, side: THREE.BackSide, roughness: 1 });
    const room = new THREE.Mesh(new THREE.BoxGeometry(roomWidth, roomHeight, roomDepth), wallMat);
    room.position.y = roomHeight / 2 - 0.1;
    scene.add(room);

    const board = new THREE.Mesh(new THREE.PlaneGeometry(10, 3), new THREE.MeshStandardMaterial({ color: 0x0b1a13, roughness: 0.9 }));
    board.position.set(0, 3.0, -roomDepth / 2 + 0.11);
    scene.add(board);

    const podium = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.2, 0.8), new THREE.MeshStandardMaterial({ color: 0x2b3b44 }));
    podium.position.set(0, 0.6, -roomDepth / 2 + 2.2);
    podium.castShadow = true;
    scene.add(podium);

    // desks & chairs
    const desksGroup = new THREE.Group();
    const rows = 3,
      cols = 6;
    const desks = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = -8 + c * 2.8;
        const z = -2 + r * 3.2;
        const desk = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.14, 1.0), new THREE.MeshStandardMaterial({ color: 0xdfe6ea }));
        desk.position.set(x, 0.76, z);
        desk.receiveShadow = true;
        desksGroup.add(desk);

        const chair = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.9), new THREE.MeshStandardMaterial({ color: 0x1a2a33 }));
        chair.scale.set(0.6, 0.6, 0.6);
        chair.position.set(x, 0.3, z - 0.6);
        chair.castShadow = true;
        desksGroup.add(chair);

        desks.push(desk);
      }
    }
    scene.add(desksGroup);

    // subtle particles
    const ptsGeo = new THREE.BufferGeometry();
    const cnt = 200;
    const pos = new Float32Array(cnt * 3);
    for (let i = 0; i < cnt; i++) {
      pos[i * 3] = (Math.random() - 0.5) * roomWidth * 0.8;
      pos[i * 3 + 1] = Math.random() * 2 + 0.5;
      pos[i * 3 + 2] = (Math.random() - 0.5) * roomDepth * 0.8;
    }
    ptsGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const ptsMat = new THREE.PointsMaterial({ size: 0.04, transparent: true, opacity: 0.12 });
    const particles = new THREE.Points(ptsGeo, ptsMat);
    scene.add(particles);

    // local avatar (try GLTF first, fallback to procedural)
    const localRoot = new THREE.Group();
    scene.add(localRoot);
    avatarRef.current.mesh = localRoot;
    avatarRef.current.mesh.position.set(0, 0, 4);

    const bodyFallback = createStylizedAvatar({ color: avatarColor, scale: avatarScale });
    // add fallback child now so there's something immediately visible
    localRoot.add(bodyFallback);

    // GLTF loader helper: load and swap into localRoot
    const loader = loaderRef.current;
    let gltfMounted = false;
    async function tryLoadGltf(url) {
      if (!url) return;
      try {
        // re-use cache
        if (gltfCacheRef.current[url]) {
          const clone = gltfCacheRef.current[url].scene.clone(true);
          replaceLocalModel(clone);
          return;
        }

        loader.load(
          url,
          (gltf) => {
            gltfCacheRef.current[url] = gltf;
            const model = gltf.scene.clone(true);
            model.traverse((n) => {
              if (n.isMesh) {
                n.castShadow = true;
                n.receiveShadow = true;
              }
            });
            replaceLocalModel(model);
          },
          undefined,
          (err) => {
            console.warn("GLTF load failed:", err);
          }
        );
      } catch (e) {
        console.warn("gltf error", e);
      }
    }

    function replaceLocalModel(model) {
      // remove all children from localRoot and add model
      while (localRoot.children.length) localRoot.remove(localRoot.children[0]);
      model.position.set(0, 0, 0);
      model.scale.set(avatarScale, avatarScale, avatarScale);
      localRoot.add(model);
      gltfMounted = true;
    }

    // try load user-provided GLTF or default after a short delay
    setTimeout(() => {
      if (gltfModelUrl) tryLoadGltf(gltfModelUrl);
      else tryLoadGltf(DEFAULT_AVATAR_GLTF);
    }, 80);

    // --- nameplate / UI helpers for peers ---
    function createPeerMesh(slot) {
      // slot: { id, x, y, z, user }
      if (!slot || !slot.id) return;
      if (peersRef.current[slot.id]) return; // already exists

      // choose either a simple box or procedural avatar depending on whether GLTF is available
      const mesh = createStylizedAvatar({ color: (slot.user?.avatar?.color || "#ffaa00"), scale: (slot.user?.avatar?.scale || 1) });
      mesh.position.set(slot.x || 0, 0, slot.z || 0);
      mesh.castShadow = true;
      scene.add(mesh);

      const nameplate = document.createElement("div");
      nameplate.className = "nameplate";
      nameplate.textContent = slot.user?.name || "Peer";
      nameplate.style.position = "absolute";
      nameplate.style.pointerEvents = "none";
      nameplate.style.whiteSpace = "nowrap";
      nameplate.style.padding = "6px 10px";
      nameplate.style.borderRadius = "8px";
      nameplate.style.background = "rgba(0,0,0,0.6)";
      nameplate.style.color = "#eaf6ff";
      nameplate.style.fontSize = "13px";
      document.body.appendChild(nameplate);

      // speech bubble placeholder
      const speech = document.createElement("div");
      speech.style.position = "absolute";
      speech.style.pointerEvents = "none";
      speech.style.padding = "6px 10px";
      speech.style.borderRadius = "10px";
      speech.style.background = "rgba(255,255,255,0.06)";
      speech.style.fontSize = "13px";
      speech.style.color = "#eaf6ff";
      speech.style.display = "none";
      document.body.appendChild(speech);

      peersRef.current[slot.id] = {
        mesh,
        targetPos: mesh.position.clone(),
        nameplate,
        speechElem: speech,
        audioEl: null,
        panner: null,
      };
    }

    // animation loop (mixers update + interpolation + camera follow)
    const clock = new THREE.Clock();
    let camTarget = new THREE.Vector3().copy(camera.position);
    function animate() {
      const dt = clock.getDelta();
      particles.rotation.y += dt * 0.02;

      // update peers lerp and nameplates
      Object.entries(peersRef.current).forEach(([id, p]) => {
        if (!p.mesh) return;
        p.mesh.position.lerp(p.targetPos, 0.16);
        // update nameplate screen pos
        if (p.nameplate) {
          const worldPos = p.mesh.position.clone();
          worldPos.y += 1.6;
          const screen = worldToScreen(worldPos, camera, renderer);
          p.nameplate.style.left = `${screen.x}px`;
          p.nameplate.style.top = `${screen.y}px`;
        }
        if (p.speechElem) {
          // place slightly above nameplate
          const pos = p.mesh.position.clone();
          pos.y += 2.0;
          const screen = worldToScreen(pos, camera, renderer);
          p.speechElem.style.left = `${screen.x}px`;
          p.speechElem.style.top = `${screen.y}px`;
        }
        // update panner if exists
        if (p.panner) {
          try {
            p.panner.setPosition(p.mesh.position.x, p.mesh.position.y, p.mesh.position.z);
          } catch (e) {}
        }
      });

      // camera smoothing - follow local avatar loosely
      const desired = avatarRef.current.mesh.position.clone().add(new THREE.Vector3(0, 3.6, 6));
      camTarget.lerp(desired, 0.06);
      camera.position.copy(camTarget);
      camera.lookAt(avatarRef.current.mesh.position);

      renderer.render(scene, camera);
      requestAnimationFrame(animate);
    }
    animate();

    function worldToScreen(pos, camera, renderer) {
      const vector = pos.clone().project(camera);
      const x = (vector.x + 1) / 2 * renderer.domElement.clientWidth;
      const y = (-vector.y + 1) / 2 * renderer.domElement.clientHeight;
      return { x, y };
    }

    // raycast click-to-seat
    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    function onClick(e) {
      mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
      mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
      raycaster.setFromCamera(mouse, camera);
      // intersect desks (desksGroup children)
      const intersects = raycaster.intersectObjects(desksGroup.children, true);
      if (intersects.length > 0) {
        const hit = intersects[0];
        const p = hit.point;
        avatarRef.current.mesh.position.set(p.x, 0, p.z + 0.6);
        // emit immediate movement update
        socketRef.current && socketRef.current.emit("avatar_move", { roomId, pos: { x: p.x, y: 0, z: p.z + 0.6 }, tokenUserId: user?.id });
      }
    }
    window.addEventListener("click", onClick);

    // handle resize
    function onResize() {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    }
    window.addEventListener("resize", onResize);

    // keyboard movement
    function onKey(e) {
      const mesh = avatarRef.current.mesh;
      if (!mesh) return;
      const step = 0.36;
      if (e.key === "w" || e.key === "ArrowUp") mesh.position.z -= step;
      if (e.key === "s" || e.key === "ArrowDown") mesh.position.z += step;
      if (e.key === "a" || e.key === "ArrowLeft") mesh.position.x -= step;
      if (e.key === "d" || e.key === "ArrowRight") mesh.position.x += step;
    }
    window.addEventListener("keydown", onKey);

    // cleanup on unmount
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("click", onClick);
      window.removeEventListener("keydown", onKey);
      // remove renderer
      try {
        mount.removeChild(renderer.domElement);
      } catch (e) {}
      // remove nameplates
      Object.values(peersRef.current).forEach((p) => {
        if (p.nameplate) p.nameplate.remove();
        if (p.speechElem) p.speechElem.remove();
        if (p.audioEl) {
          p.audioEl.pause();
          p.audioEl.srcObject = null;
          p.audioEl.remove();
        }
        if (p.panner) {
          try {
            p.panner.disconnect();
          } catch (e) {}
        }
      });
      peersRef.current = {};
      // stop local stream
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      if (audioCtxRef.current) {
        try {
          audioCtxRef.current.close();
        } catch (e) {}
      }
      // close peer connections
      Object.values(pcMapRef.current).forEach((pc) => pc.close());
      pcMapRef.current = {};
    };
    // end of scene effect
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------------- Socket.IO + WebRTC + control handlers ---------------- */
  useEffect(() => {
    // setup socket
    const socket = io(SERVER, { transports: ["websocket"], auth: { token } });
    socketRef.current = socket;

    // audio context (created on user gesture to avoid autoplay block)
    if (!audioCtxRef.current) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      try {
        audioCtxRef.current = new AudioContext();
      } catch (e) {
        audioCtxRef.current = null;
      }
    }

    socket.on("connect", () => {
      // join the room with user + avatar meta
      socket.emit("join_room", {
        roomId,
        user: {
          id: user?.id,
          name: user?.name,
          avatar: { color: avatarColor, scale: avatarScale, gltfModel: gltfModelUrl },
        },
      });
    });

    socket.on("initial_avatars", (avatars) => {
      setConnectedCount(Math.max(1, avatars.length + 1));
      avatars.forEach((a) => {
        // a: { id, x, y, z, user }
        createPeerUI(a);
      });
    });

    socket.on("peer_joined", ({ id, avatar }) => {
      setConnectedCount((c) => c + 1);
      createPeerUI({ ...avatar, id });
      // automatically start WebRTC negotiation to new peer if mic is on
      if (micOn) startWebRtcAsCaller(id);
    });

    socket.on("movement_update", ({ id, pos }) => {
      const peer = peersRef.current[id];
      if (peer) {
        peer.targetPos.set(pos.x, pos.y || 0, pos.z);
      }
    });

    socket.on("peer_left", ({ id }) => {
      const p = peersRef.current[id];
      if (p) {
        if (p.mesh && p.mesh.parent) p.mesh.parent.remove(p.mesh);
        if (p.nameplate) p.nameplate.remove();
        if (p.speechElem) p.speechElem.remove();
        if (p.audioEl) {
          p.audioEl.pause();
          p.audioEl.srcObject = null;
          p.audioEl.remove();
        }
        delete peersRef.current[id];
      }
      // close pc if exists
      if (pcMapRef.current[id]) {
        try {
          pcMapRef.current[id].close();
        } catch (e) {}
        delete pcMapRef.current[id];
      }
      setConnectedCount((c) => Math.max(1, c - 1));
    });

    socket.on("chat", ({ from, text }) => {
      setMessages((prev) => [...prev.slice(-40), { from, text }]);
    });

    // WebRTC signalling
    socket.on("webrtc:offer", async ({ offer, fromSocketId, meta }) => {
      await handleIncomingOffer(fromSocketId, offer);
    });

    socket.on("webrtc:answer", async ({ answer, fromSocketId }) => {
      const pc = pcMapRef.current[fromSocketId];
      if (pc) {
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(answer));
        } catch (e) {
          console.warn("setRemoteDescription err", e);
        }
      }
    });

    socket.on("webrtc:ice-candidate", async ({ candidate, fromSocketId }) => {
      const pc = pcMapRef.current[fromSocketId];
      if (pc && candidate) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) {
          console.warn("addIce fail", e);
        }
      }
    });

    // periodic movement push
    const posInterval = setInterval(() => {
      const mesh = avatarRef.current.mesh;
      if (!mesh) return;
      socket.emit("avatar_move", { roomId, pos: { x: mesh.position.x, y: mesh.position.y, z: mesh.position.z }, tokenUserId: user?.id });
    }, 150);

    // get local audio stream early (but still user gesture required to resume audio context)
    async function initLocalStream() {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        localStreamRef.current = s;
      } catch (err) {
        // user may deny; we will re-request on mic toggle
        console.warn("getUserMedia failed:", err);
        localStreamRef.current = null;
      }
    }
    initLocalStream();

    // cleanup on effect end
    return () => {
      clearInterval(posInterval);
      try {
        socket.disconnect();
      } catch (e) {}
      // close pcs
      Object.values(pcMapRef.current).forEach((pc) => pc.close());
      pcMapRef.current = {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, token, avatarColor, avatarScale, gltfModelUrl, micOn]);

  /* ---------------- createPeerUI helper ---------------- */
  function createPeerUI(slot) {
    // ensure slot has id
    if (!slot || !slot.id) return;
    if (peersRef.current[slot.id]) return;
    // if scene not ready yet - retry
    const sceneRoot = avatarRef.current.mesh?.parent;
    if (!sceneRoot) {
      setTimeout(() => createPeerUI(slot), 200);
      return;
    }
    // create mesh and nameplate
    const mesh = createStylizedAvatar({ color: (slot.user?.avatar?.color || "#ffaa00"), scale: (slot.user?.avatar?.scale || 1) });
    mesh.position.set(slot.x || 0, 0, slot.z || 0);
    mesh.castShadow = true;
    sceneRoot.add(mesh);

    const nameplate = document.createElement("div");
    nameplate.className = "nameplate";
    nameplate.textContent = slot.user?.name || "Peer";
    nameplate.style.position = "absolute";
    nameplate.style.pointerEvents = "none";
    nameplate.style.whiteSpace = "nowrap";
    nameplate.style.padding = "6px 10px";
    nameplate.style.borderRadius = "8px";
    nameplate.style.background = "rgba(0,0,0,0.6)";
    nameplate.style.color = "#eaf6ff";
    nameplate.style.fontSize = "13px";
    document.body.appendChild(nameplate);

    const speech = document.createElement("div");
    speech.style.position = "absolute";
    speech.style.pointerEvents = "none";
    speech.style.padding = "6px 10px";
    speech.style.borderRadius = "10px";
    speech.style.background = "rgba(255,255,255,0.06)";
    speech.style.fontSize = "13px";
    speech.style.color = "#eaf6ff";
    speech.style.display = "none";
    document.body.appendChild(speech);

    peersRef.current[slot.id] = {
      mesh,
      targetPos: mesh.position.clone(),
      nameplate,
      speechElem: speech,
      audioEl: null,
      panner: null,
    };
  }

  /* ---------------- WebRTC helpers ---------------- */
  async function startWebRtcAsCaller(peerSocketId) {
    if (!socketRef.current) return;
    if (pcMapRef.current[peerSocketId]) return; // already negotiating
    const iceServers = await getIceServers();
    const pc = new RTCPeerConnection({ iceServers });
    pcMapRef.current[peerSocketId] = pc;

    // add local stream tracks
    if (!localStreamRef.current) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        localStreamRef.current = s;
      } catch (e) {
        console.warn("getUserMedia error:", e);
      }
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => pc.addTrack(t, localStreamRef.current));
    }

    // ontrack -> attach remote audio and spatialize
    pc.ontrack = (ev) => {
      const stream = ev.streams[0];
      attachRemoteAudio(peerSocketId, stream);
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        socketRef.current.emit("webrtc:ice-candidate", { toSocketId: peerSocketId, candidate: ev.candidate, fromSocketId: socketRef.current.id });
      }
    };

    // create offer
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socketRef.current.emit("webrtc:offer", { toSocketId: peerSocketId, offer, fromSocketId: socketRef.current.id, meta: { name: user?.name } });
    } catch (e) {
      console.warn("createOffer failed:", e);
    }
  }

  async function handleIncomingOffer(fromSocketId, offer) {
    if (pcMapRef.current[fromSocketId]) {
      // Already have a PC - close it and recreate
      try {
        pcMapRef.current[fromSocketId].close();
      } catch (e) {}
      delete pcMapRef.current[fromSocketId];
    }
    const iceServers = await getIceServers();
    const pc = new RTCPeerConnection({ iceServers });
    pcMapRef.current[fromSocketId] = pc;

    if (!localStreamRef.current) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        localStreamRef.current = s;
      } catch (e) {
        console.warn("getUserMedia error on answer:", e);
      }
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => pc.addTrack(t, localStreamRef.current));
    }

    pc.ontrack = (ev) => {
      const stream = ev.streams[0];
      attachRemoteAudio(fromSocketId, stream);
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        socketRef.current.emit("webrtc:ice-candidate", { toSocketId: fromSocketId, candidate: ev.candidate, fromSocketId: socketRef.current.id });
      }
    };

    try {
      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socketRef.current.emit("webrtc:answer", { toSocketId: fromSocketId, answer, fromSocketId: socketRef.current.id });
    } catch (e) {
      console.warn("handleIncomingOffer err", e);
    }
  }

  function attachRemoteAudio(peerId, stream) {
    // create / reuse audio element for peer
    let audioEl = document.getElementById("audio-" + peerId);
    if (!audioEl) {
      audioEl = document.createElement("audio");
      audioEl.id = "audio-" + peerId;
      audioEl.autoplay = true;
      audioEl.style.display = "none";
      document.body.appendChild(audioEl);
    }
    audioEl.srcObject = stream;

    // create spatial panner using AudioContext if available
    if (audioCtxRef.current) {
      try {
        const src = audioCtxRef.current.createMediaStreamSource(stream);
        const panner = audioCtxRef.current.createPanner();
        panner.panningModel = "HRTF";
        panner.distanceModel = "inverse";
        panner.refDistance = 1;
        panner.maxDistance = 20;
        panner.rolloffFactor = 1;
        src.connect(panner);
        panner.connect(audioCtxRef.current.destination);

        // store panner to update its position each frame
        if (peersRef.current[peerId]) {
          peersRef.current[peerId].panner = panner;
          peersRef.current[peerId].audioEl = audioEl;
        }
      } catch (e) {
        console.warn("spatial audio failed:", e);
      }
    } else {
      // fallback: just play audio element alone
      if (peersRef.current[peerId]) {
        peersRef.current[peerId].audioEl = audioEl;
      }
    }
  }

  /* ---------------- UI actions ---------------- */
  async function toggleMic() {
    // must be triggered by user gesture
    if (!micOn) {
      // turn on
      try {
        // resume audio context if needed
        if (audioCtxRef.current && audioCtxRef.current.state === "suspended") {
          await audioCtxRef.current.resume();
        }
        if (!localStreamRef.current) {
          localStreamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true });
        }
        setMicOn(true);
        // start negotiation to existing peers
        Object.keys(peersRef.current).forEach((peerId) => {
          startWebRtcAsCaller(peerId);
        });
      } catch (e) {
        console.warn("Mic start failed:", e);
        setMicOn(false);
      }
    } else {
      // turn off: stop local tracks and close outgoing senders (we keep PCs but remove tracks)
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      // close and clear pcs (simple)
      Object.values(pcMapRef.current).forEach((pc) => {
        try {
          pc.close();
        } catch (e) {}
      });
      pcMapRef.current = {};
      setMicOn(false);
      // remove audio elements for peers
      Object.values(peersRef.current).forEach((p) => {
        if (p.audioEl) {
          p.audioEl.pause();
          p.audioEl.srcObject = null;
          p.audioEl.remove();
          p.audioEl = null;
        }
        if (p.panner) {
          try {
            p.panner.disconnect();
          } catch (e) {}
          p.panner = null;
        }
      });
    }
  }

  async function sendMessage() {
    if (!msgText.trim() || !socketRef.current) return;
    socketRef.current.emit("chat", { roomId, from: user?.name || "Me", text: msgText });
    setMessages((prev) => [...prev.slice(-40), { from: "Me", text: msgText }]);
    setMsgText("");
  }

  async function saveAvatarToServer() {
    try {
      const body = { color: avatarColor, scale: avatarScale, gltfModel: gltfModelUrl };
      const res = await fetch((import.meta.env.VITE_SERVER_URL || SERVER) + "/api/avatar", {
        method: "PUT",
        headers: { "content-type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(body),
      });
      if (res.ok) alert("Saved avatar!");
      else {
        const text = await res.text();
        alert("Failed to save avatar: " + text);
      }
    } catch (e) {
      alert("Failed to save avatar: " + e.message);
    }
  }

  async function fetchAndPlayReplay() {
    try {
      const res = await fetch((import.meta.env.VITE_SERVER_URL || SERVER) + `/api/rooms/${roomId}/logs`, {
        headers: { Authorization: "Bearer " + token },
      });
      if (!res.ok) {
        const t = await res.text();
        alert("Failed to fetch logs: " + t);
        return;
      }
      const data = await res.json();
      const logs = data.logs || [];
      if (!logs.length) {
        alert("No logs available");
        return;
      }
      // group logs by user
      const byUser = {};
      logs.forEach((l) => {
        byUser[l.userId] = byUser[l.userId] || [];
        byUser[l.userId].push(l);
      });

      // play ghost avatars
      Object.entries(byUser).forEach(([uid, arr]) => {
        const ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1.8, 1), new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 }));
        const sceneRoot = avatarRef.current.mesh?.parent;
        if (!sceneRoot) return;
        ghost.position.set(arr[0].x || 0, 0.9, arr[0].z || 0);
        sceneRoot.add(ghost);
        let i = 0;
        const step = () => {
          if (i >= arr.length) {
            try {
              ghost.parent.remove(ghost);
            } catch (e) {}
            return;
          }
          ghost.position.set(arr[i].x, 0.9, arr[i].z);
          i++;
          setTimeout(step, 120);
        };
        step();
      });
    } catch (e) {
      alert("Replay failed: " + e.message);
    }
  }

  /* ---------------- small helpers ---------------- */
  function showSpeechAbove(peerId, text) {
    const p = peersRef.current[peerId];
    if (!p || !p.speechElem) return;
    p.speechElem.textContent = text;
    p.speechElem.style.display = "block";
    setTimeout(() => {
      if (p && p.speechElem) p.speechElem.style.display = "none";
    }, 3500);
  }

  // whenever avatarColor/avatarScale/gltfModelUrl changes we update local avatar visuals
  useEffect(() => {
    const localRoot = avatarRef.current.mesh;
    if (!localRoot) return;
    // if a GLTF url is set, try to load it; otherwise update procedural fallback
    const loader = loaderRef.current;
    if (gltfModelUrl) {
      loader.load(
        gltfModelUrl,
        (gltf) => {
          // replace children
          while (localRoot.children.length) localRoot.remove(localRoot.children[0]);
          const model = gltf.scene.clone(true);
          model.traverse((n) => {
            if (n.isMesh) {
              n.castShadow = true;
              n.receiveShadow = true;
            }
          });
          model.scale.set(avatarScale, avatarScale, avatarScale);
          localRoot.add(model);
        },
        undefined,
        (err) => {
          console.warn("avatar gltf load failed, using procedural fallback", err);
          // fallback to procedural
          while (localRoot.children.length) localRoot.remove(localRoot.children[0]);
          localRoot.add(createStylizedAvatar({ color: avatarColor, scale: avatarScale }));
        }
      );
    } else {
      // procedural fallback
      while (localRoot.children.length) localRoot.remove(localRoot.children[0]);
      localRoot.add(createStylizedAvatar({ color: avatarColor, scale: avatarScale }));
    }
  }, [avatarColor, avatarScale, gltfModelUrl]);

  /* ---------------- small CSS injection for nameplates + UI styling (optional) ---------------- */
  useEffect(() => {
    const id = "metaverse-scene-styles";
    if (document.getElementById(id)) return;
    const style = document.createElement("style");
    style.id = id;
    style.textContent = `
      .nameplate { pointer-events:none; }
      .card {
        background: linear-gradient(180deg, rgba(255,255,255,0.02), rgba(255,255,255,0.01));
        border: 1px solid rgba(255,255,255,0.04);
        padding: 12px;
        border-radius: 10px;
        color: #eaf6ff;
        font-family: Inter, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial;
      }
      .btn { background: rgba(255,255,255,0.04); color: #eaf6ff; border: none; padding: 8px 10px; border-radius: 8px; cursor: pointer; }
      .btn-primary { background: linear-gradient(90deg,#2bb6ff,#6b8cff); color: #051027; border: none; padding: 8px 12px; border-radius: 8px; cursor: pointer; font-weight:700; }
      .input { background: rgba(255,255,255,0.02); color: #eaf6ff; border: 1px solid rgba(255,255,255,0.03); padding: 8px; border-radius: 8px; width: 100%; }
      .chat-box { position: absolute; left: 20px; bottom: 20px; width: 340px; }
      .chat-list { max-height: 180px; overflow-y: auto; padding: 8px 0; }
      .chat-input { display:flex; gap:8px; margin-top:8px; }
    `;
    document.head.appendChild(style);
  }, []);

  // final render UI
  return (
    <>
      <div ref={mountRef} style={{ height: "100vh", width: "100vw", position: "absolute", inset: 0 }} />

      {/* top left: instructions */}
      <div style={{ position: "absolute", left: 20, top: 20, color: "#9fb0c6", fontSize: 13 }}>
        Click seats to teleport • WASD / Arrows to move
      </div>

      {/* right panel: avatar controls */}
      <div style={{ position: "absolute", right: 20, top: 20, width: 320 }}>
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ fontWeight: 800 }}>{roomId}</div>
            <div style={{ fontSize: 13, color: "#9aa6b2" }}>{connectedCount} users</div>
          </div>

          <div style={{ marginTop: 10, color: "#9aa6b2", fontSize: 13 }}>You: {user?.name || "Guest"}</div>

          <div style={{ marginTop: 10 }}>
            <div style={{ fontSize: 13, color: "#9aa6b2", marginBottom: 8 }}>Avatar color</div>
            <input type="color" value={avatarColor} onChange={(e) => setAvatarColor(e.target.value)} />

            <div style={{ marginTop: 8, fontSize: 13, color: "#9aa6b2" }}>Scale</div>
            <input type="range" min="0.6" max="1.6" step="0.05" value={avatarScale} onChange={(e) => setAvatarScale(Number(e.target.value))} />

            <div style={{ marginTop: 8, fontSize: 13, color: "#9aa6b2" }}>GLTF model URL (optional)</div>
            <input className="input" value={gltfModelUrl || ""} placeholder="https://.../model.glb" onChange={(e) => setGltfModelUrl(e.target.value)} />

            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn" onClick={saveAvatarToServer}>Save Avatar</button>
              <button className="btn" style={{ background: "#ff6b6b" }} onClick={() => onLogout?.()}>Logout</button>
            </div>

            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn" onClick={fetchAndPlayReplay}>Play Replay</button>
              <button className="btn" onClick={async () => { await toggleMic(); }}>{micOn ? "Mute" : "Mic"}</button>
            </div>
          </div>
        </div>
      </div>

      {/* Chat box */}
      <div className="chat-box card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontWeight: 700 }}>Chat</div>
          <div style={{ fontSize: 12, color: "#9fb0c6" }}>{messages.length} msgs</div>
        </div>

        <div className="chat-list" style={{ marginTop: 8 }}>
          {messages.length === 0 ? <div style={{ color: "#9fb0c6" }}>Be the first to say hi 👋</div> : messages.map((m, i) => (
            <div key={i} style={{ margin: "6px 0", fontSize: 13 }}>
              <strong style={{ color: "#eaf6ff" }}>{m.from}: </strong><span style={{ color: "#dfeaf6" }}>{m.text}</span>
            </div>
          ))}
        </div>

        <div className="chat-input" style={{ marginTop: 8 }}>
          <input className="input" value={msgText} onChange={(e) => setMsgText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") sendMessage(); }} placeholder="Say something..." />
          <button className="btn-primary" onClick={sendMessage}>Send</button>
        </div>
      </div>
    </>
  );
}
