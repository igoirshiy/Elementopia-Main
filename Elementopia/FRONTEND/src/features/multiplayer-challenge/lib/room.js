import { supabase } from "@/integrations/supabase/client";
import { autoNickname, getSessionId } from "@/features/auth-user/lib/session";
import { generatePuzzle } from "@/features/resonance-puzzle/lib/puzzles";

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function genCode(len = 5) {
  let out = "";
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  return out;
}

export async function createRoom(nickname, teamSize, difficulty = "medium", maxQuestions = 3) {
  const sessionId = getSessionId();
  const host = (nickname.trim() || autoNickname()).slice(0, 20);
  const size = 1;

  for (let i = 0; i < 5; i++) {
    const code = genCode();
    const { data: room, error } = await supabase
      .from("rooms")
      .insert({
        code,
        host_session_id: sessionId,
        host_nickname: host,
        status: "lobby",
        team_size: size,
        puzzle: {
          difficulty,
          maxQuestions,
          currentQuestionIndex: 0,
          questions: [],
          scores: { A: 0, B: 0 }
        }
      })
      .select()
      .single();
    if (error) {
      if (error.message.toLowerCase().includes("duplicate")) continue;
      throw error;
    }
    // Seat host on team A.
    const { error: pErr } = await supabase.from("room_players").insert({
      room_id: room.id,
      session_id: sessionId,
      nickname: host,
      team: "A",
      is_host: true,
    });
    if (pErr) throw pErr;
    return room;
  }
  throw new Error("Could not generate a unique room code");
}

export async function updateRoomSettings(roomId, difficulty, maxQuestions) {
  const { data: room } = await supabase
    .from("rooms")
    .select("puzzle")
    .eq("id", roomId)
    .maybeSingle();

  const nextPuzzle = {
    ...(room?.puzzle || {}),
    difficulty,
    maxQuestions
  };

  await supabase
    .from("rooms")
    .update({ puzzle: nextPuzzle })
    .eq("id", roomId);
}

export async function joinRoom(code, nickname) {
  const sessionId = getSessionId();
  const nick = (nickname.trim() || autoNickname()).slice(0, 20);
  const normalized = code.toUpperCase().trim();

  const { data: room, error: fetchErr } = await supabase
    .from("rooms")
    .select("*")
    .eq("code", normalized)
    .maybeSingle();
  if (fetchErr) throw fetchErr;
  if (!room) throw new Error("Room Not Found");

  const { data: existing } = await supabase
    .from("room_players")
    .select("*")
    .eq("room_id", room.id)
    .eq("session_id", sessionId)
    .maybeSingle();
  if (existing) return room;

  if (room.status !== "lobby") throw new Error("Match already in progress");

  const { data: players } = await supabase
    .from("room_players")
    .select("team, nickname, session_id")
    .eq("room_id", room.id);

  const existingPlayers = players ?? [];
  const teamA = existingPlayers.filter((p) => p.team === "A").length;
  const teamB = existingPlayers.filter((p) => p.team === "B").length;
  const maxCapacity = 2;

  if (existingPlayers.length >= maxCapacity || (teamA >= 1 && teamB >= 1)) {
    throw new Error("Room is full! 1v1 duel already has 2 participants.");
  }

  // Ensure nickname uniqueness within the room so players don't collide
  let finalNick = nick;
  const nickExists = existingPlayers.some(p => p.nickname.toLowerCase() === nick.toLowerCase());
  if (nickExists) {
    finalNick = `${nick.slice(0, 14)}_${Math.floor(Math.random() * 89 + 10)}`;
  }

  // Auto-balance: fill team B first until equal, then balance.
  const team = teamB < room.team_size && teamB <= teamA ? "B" : "A";

  const { error: insErr } = await supabase.from("room_players").insert({
    room_id: room.id,
    session_id: sessionId,
    nickname: finalNick,
    team,
    is_host: false,
  });
  if (insErr) throw insErr;
  return room;
}

export async function switchTeam(roomId, sessionId, team) {
  await supabase
    .from("room_players")
    .update({ team })
    .eq("room_id", roomId)
    .eq("session_id", sessionId);
}

export async function startMatch(code) {
  // Fetch current room to read difficulty and max questions
  const { data: room } = await supabase
    .from("rooms")
    .select("*")
    .eq("code", code)
    .maybeSingle();
  if (!room) throw new Error("Room not found");

  const meta = room.puzzle || {};
  const difficulty = meta.difficulty || "medium";
  const maxQuestions = meta.maxQuestions || 3;

  // Generate distinct questions for both Team A and Team B per round
  const questions = [];
  const seenIdsA = new Set();
  const seenIdsB = new Set();
  for (let i = 0; i < maxQuestions; i++) {
    let puzzleA = null;
    let puzzleB = null;

    // Pick puzzle for Team A
    for (let attempt = 0; attempt < 10; attempt++) {
      const qSeedA = Math.floor(Math.random() * 1_000_000);
      puzzleA = generatePuzzle(qSeedA, difficulty);
      if (!seenIdsA.has(puzzleA.id)) break;
    }
    seenIdsA.add(puzzleA.id);

    // Pick puzzle for Team B (distinct from Team A in this round)
    for (let attempt = 0; attempt < 15; attempt++) {
      const qSeedB = Math.floor(Math.random() * 1_000_000);
      puzzleB = generatePuzzle(qSeedB, difficulty);
      if (puzzleB.id !== puzzleA.id && !seenIdsB.has(puzzleB.id)) break;
    }
    if (!puzzleB || puzzleB.id === puzzleA.id) {
      for (let attempt = 0; attempt < 20; attempt++) {
        const qSeedB = Math.floor(Math.random() * 1_000_000);
        const candidate = generatePuzzle(qSeedB, difficulty);
        if (candidate.id !== puzzleA.id) {
          puzzleB = candidate;
          break;
        }
      }
    }
    if (puzzleB) seenIdsB.add(puzzleB.id);

    questions.push({
      round: i + 1,
      A: puzzleA,
      B: puzzleB || puzzleA,
      ...puzzleA
    });
  }

  const startAt = new Date(Date.now() + 3500).toISOString();

  // Reset player progress
  await supabase
    .from("room_players")
    .update({ finished_at: null, steps: null, errors: 0 })
    .eq("room_id", room.id);

  const patch = {
    status: "countdown",
    puzzle: {
      difficulty,
      maxQuestions,
      currentQuestionIndex: 0,
      questions,
      scores: { A: 0, B: 0 }
    },
    started_at: startAt,
    winning_team: null,
    winner: null,
  };
  const { error } = await supabase.from("rooms").update(patch).eq("code", code);
  if (error) throw error;
}

export async function submitSolved(roomId, sessionId, steps, errors) {
  const now = new Date().toISOString();
  await supabase
    .from("room_players")
    .update({ finished_at: now, steps, errors })
    .eq("room_id", roomId)
    .eq("session_id", sessionId);

  // Check if a team has completed.
  const { data: room } = await supabase.from("rooms").select("*").eq("id", roomId).maybeSingle();
  if (!room || !room.puzzle) return;

  const { data: players } = await supabase
    .from("room_players")
    .select("team, finished_at, errors")
    .eq("room_id", roomId);
  if (!players) return;

  const teamA = players.filter((p) => p.team === "A");
  const teamB = players.filter((p) => p.team === "B");
  const aDone = teamA.length === room.team_size && teamA.every((p) => p.finished_at);
  const bDone = teamB.length === room.team_size && teamB.every((p) => p.finished_at);

  let winning = null;
  if (aDone && bDone) {
    const aErr = teamA.reduce((s, p) => s + (p.errors ?? 0), 0);
    const bErr = teamB.reduce((s, p) => s + (p.errors ?? 0), 0);
    winning = aErr < bErr ? "A" : bErr < aErr ? "B" : "draw";
  } else if (aDone) winning = "A";
  else if (bDone) winning = "B";

  if (winning) {
    const puzzleMeta = { ...room.puzzle };
    if (!puzzleMeta.scores) puzzleMeta.scores = { A: 0, B: 0 };

    if (winning === "A") puzzleMeta.scores.A += 1;
    else if (winning === "B") puzzleMeta.scores.B += 1;
    else {
      puzzleMeta.scores.A += 1;
      puzzleMeta.scores.B += 1;
    }

    const nextIndex = puzzleMeta.currentQuestionIndex + 1;
    if (nextIndex < puzzleMeta.maxQuestions) {
      puzzleMeta.currentQuestionIndex = nextIndex;
      const startAt = new Date(Date.now() + 3500).toISOString();

      await supabase
        .from("room_players")
        .update({ finished_at: null, steps: null, errors: 0 })
        .eq("room_id", roomId);

      await supabase
        .from("rooms")
        .update({
          status: "countdown",
          puzzle: puzzleMeta,
          started_at: startAt
        })
        .eq("id", roomId);
    } else {
      let overallWinner = "draw";
      if (puzzleMeta.scores.A > puzzleMeta.scores.B) overallWinner = "A";
      else if (puzzleMeta.scores.B > puzzleMeta.scores.A) overallWinner = "B";

      await supabase
        .from("rooms")
        .update({
          winning_team: overallWinner,
          status: "finished",
          puzzle: puzzleMeta
        })
        .eq("id", roomId);
    }
  }
}

export async function bumpSteps(roomId, sessionId, steps) {
  await supabase
    .from("room_players")
    .update({ steps })
    .eq("room_id", roomId)
    .eq("session_id", sessionId);
}

export async function bumpErrors(roomId, sessionId, current) {
  await supabase
    .from("room_players")
    .update({ errors: current })
    .eq("room_id", roomId)
    .eq("session_id", sessionId);
}

export async function returnToLobby(code) {
  const { data: room } = await supabase.from("rooms").select("*").eq("code", code).maybeSingle();
  if (!room) return;

  const currentDifficulty = room.puzzle?.difficulty || "medium";
  const currentMaxQuestions = room.puzzle?.maxQuestions || 3;

  await supabase
    .from("room_players")
    .update({ finished_at: null, steps: null, errors: 0 })
    .eq("room_id", room.id);

  await supabase
    .from("rooms")
    .update({
      status: "lobby",
      puzzle: {
        difficulty: currentDifficulty,
        maxQuestions: currentMaxQuestions,
        currentQuestionIndex: 0,
        questions: [],
        scores: { A: 0, B: 0 }
      },
      started_at: null,
      winning_team: null,
      winner: null,
    })
    .eq("code", code);
}

export async function advanceToNextRound(roomId) {
  const { data: room } = await supabase.from("rooms").select("*").eq("id", roomId).maybeSingle();
  if (!room || !room.puzzle) return;
  if (room.status === "countdown") return;

  const puzzleMeta = { ...room.puzzle };
  const nextIndex = puzzleMeta.currentQuestionIndex + 1;

  if (nextIndex < puzzleMeta.maxQuestions) {
    puzzleMeta.currentQuestionIndex = nextIndex;
    const startAt = new Date(Date.now() + 3500).toISOString();

    await supabase
      .from("room_players")
      .update({ finished_at: null, steps: null, errors: 0 })
      .eq("room_id", roomId);

    await supabase
      .from("rooms")
      .update({
        status: "countdown",
        puzzle: puzzleMeta,
        started_at: startAt
      })
      .eq("id", roomId);
  } else {
    let overallWinner = "draw";
    if (puzzleMeta.scores.A > puzzleMeta.scores.B) overallWinner = "A";
    else if (puzzleMeta.scores.B > puzzleMeta.scores.A) overallWinner = "B";

    await supabase
      .from("rooms")
      .update({
        winning_team: overallWinner,
        status: "finished",
        puzzle: puzzleMeta
      })
      .eq("id", roomId);
  }
}

export async function forfeitMatch(roomId, winningTeam, forfeitingSessionId, reason = "Opponent surrendered or exited the match.") {
  const { data: room } = await supabase.from("rooms").select("*").eq("id", roomId).maybeSingle();
  if (!room || room.status === "finished") return;

  const puzzleMeta = { ...(room.puzzle || {}) };
  puzzleMeta.forfeitReason = reason;
  if (!puzzleMeta.scores) puzzleMeta.scores = { A: 0, B: 0 };
  if (winningTeam === "A") puzzleMeta.scores.A = Math.max(puzzleMeta.scores.A, 1);
  if (winningTeam === "B") puzzleMeta.scores.B = Math.max(puzzleMeta.scores.B, 1);

  if (forfeitingSessionId) {
    try {
      await supabase
        .from("room_players")
        .delete()
        .eq("room_id", roomId)
        .eq("session_id", forfeitingSessionId);
    } catch (e) {
      console.warn("Failed to delete forfeiting player row:", e);
    }
  }

  const { data, error } = await supabase
    .from("rooms")
    .update({
      winning_team: winningTeam,
      status: "finished",
      puzzle: puzzleMeta,
    })
    .eq("id", roomId)
    .select()
    .single();

  if (error) {
    console.error("Failed to execute forfeit:", error);
    throw error;
  }
  return data;
}

export async function leaveRoom(roomId, sessionId, currentStatus, currentTeam) {
  if (currentStatus === "countdown" || currentStatus === "active") {
    const winningTeam = currentTeam === "A" ? "B" : "A";
    await forfeitMatch(roomId, winningTeam, sessionId, "Opponent exited the match.");
  } else {
    await supabase
      .from("room_players")
      .delete()
      .eq("room_id", roomId)
      .eq("session_id", sessionId);

    const { data: remaining } = await supabase
      .from("room_players")
      .select("id, is_host")
      .eq("room_id", roomId);

    if (!remaining || remaining.length === 0) {
      await supabase.from("rooms").delete().eq("id", roomId);
    } else if (!remaining.some(r => r.is_host)) {
      await supabase.from("room_players").update({ is_host: true }).eq("id", remaining[0].id);
    }
  }
}
