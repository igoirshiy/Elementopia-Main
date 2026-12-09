package com.elementopia.backend.features.matchmaking_lobby;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.util.Optional;
import java.util.Random;

@Service
@SuppressWarnings("null")
public class RoomManagerService {

    private final MatchSessionRepository sessionRepository;

    // Alphanumeric pool excluding confusing characters (like 0 and O, 1 and I)
    private static final String CODE_POOL = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

    public RoomManagerService(MatchSessionRepository sessionRepository) {
        this.sessionRepository = sessionRepository;
    }

    public MatchSession createLobby(String hostNickname) {
        String generatedCode = generateUniqueRoomCode();
        MatchSession newSession = new MatchSession(generatedCode, hostNickname);
        return sessionRepository.save(newSession);
    }

    @Transactional
    public boolean joinLobby(String roomCode, String guestNickname) {
        if (roomCode == null || guestNickname == null || guestNickname.trim().isEmpty()) {
            return false;
        }

        String normalizedCode = roomCode.trim().toUpperCase();
        String trimmedGuest = guestNickname.trim();
        Optional<MatchSession> sessionOpt = sessionRepository.findByRoomCodeForUpdate(normalizedCode);

        if (sessionOpt.isPresent()) {
            MatchSession session = sessionOpt.get();

            // Enforce strict 1v1 capacity: room must be WAITING, have no guest yet, and reject duplicate host join
            if ("WAITING".equals(session.getStatus())
                    && session.getGuestNickname() == null
                    && !trimmedGuest.equalsIgnoreCase(session.getHostNickname())) {
                session.setGuestNickname(trimmedGuest);
                session.setStatus("IN_PROGRESS");
                sessionRepository.save(session);
                return true;
            }
        }
        return false;
    }

    private String generateUniqueRoomCode() {
        Random random = new Random();
        StringBuilder code;

        // Loop ensures we don't accidentally generate a code that is already active
        do {
            code = new StringBuilder(5);
            for (int i = 0; i < 5; i++) {
                code.append(CODE_POOL.charAt(random.nextInt(CODE_POOL.length())));
            }
        } while (sessionRepository.existsById(code.toString()));

        return code.toString();
    }
}