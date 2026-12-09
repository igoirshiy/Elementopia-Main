package com.elementopia.backend.features.matchmaking_lobby;

import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Optional;

@Repository
public interface MatchSessionRepository extends JpaRepository<MatchSession, String> {
    // Pessimistic write lock serializes concurrent join requests for the same 1v1 room code
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT m FROM MatchSession m WHERE m.roomCode = :roomCode")
    Optional<MatchSession> findByRoomCodeForUpdate(@Param("roomCode") String roomCode);
}