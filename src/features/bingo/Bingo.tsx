import { useEffect, useMemo, useState } from "react";
import { useVibration } from "@baditaflorin/mesh-common";
import { createRoomSync } from "../sync/yjsRoom";
import { maybeFetchTurnCredentials } from "../sync/iceConfig";
import { generateCard, isWin } from "./items";
import { appConfig } from "../../shared/config";

type ClaimRec = { by: string; at: number };

type Props = {
  roomId: string;
  /** The name as it stands in the field; empty for somebody who typed none. */
  typedName: string;
  onMyNameChange: (next: string) => void;
};

// Random 6-hex disambiguator so two players with the same name in the same
// car get different cards (see docs/adr/0002-card-generation.md). It must be
// generated once per device and persisted — not regenerated on every mount —
// otherwise a page refresh (e.g. after a mobile reconnect in the car) hands
// the player a brand-new, unrecognizable card and silently discards their
// in-progress spotting on a still-live round.
const PLAYER_SUFFIX_KEY = `${appConfig.storagePrefix}:playerSuffix`;

function getOrCreatePlayerSuffix(): string {
  const existing = localStorage.getItem(PLAYER_SUFFIX_KEY);
  if (existing) return existing;
  const created = crypto.randomUUID().slice(0, 6);
  localStorage.setItem(PLAYER_SUFFIX_KEY, created);
  return created;
}

export function Bingo({ roomId, typedName, onMyNameChange }: Props) {
  const [armed, setArmed] = useState(false);
  const [card, setCard] = useState<string[]>([]);
  const [claims, setClaims] = useState<Record<string, ClaimRec>>({});
  const [winner, setWinner] = useState<string | null>(null);
  // Two people without a name must not look like one: claims belong to a name.
  const myName = typedName.trim() || `Player ${getOrCreatePlayerSuffix().slice(0, 3)}`;
  const myId = useMemo(() => `${myName}|${getOrCreatePlayerSuffix()}`, [myName]);
  const haptic = useVibration();

  const mesh = useMemo(() => {
    if (!armed) return null;
    const room = createRoomSync(roomId);
    const yClaims = room.doc.getMap<ClaimRec>("claims");
    const yWinner = room.doc.getMap<{ name: string }>("winner");
    return { room, yClaims, yWinner };
  }, [armed, roomId]);

  useEffect(() => {
    if (!armed) return;
    void maybeFetchTurnCredentials();
  }, [armed]);

  useEffect(() => {
    return () => {
      mesh?.room.provider?.destroy();
    };
  }, [mesh]);

  useEffect(() => {
    if (!armed) return;
    void (async () => {
      const c = await generateCard(roomId, myId);
      setCard(c);
    })();
  }, [armed, roomId, myId]);

  useEffect(() => {
    if (!mesh) return undefined;
    const refresh = () => {
      setClaims(Object.fromEntries(mesh.yClaims.entries()));
      const w = mesh.yWinner.get("first");
      setWinner(w?.name ?? null);
    };
    mesh.yClaims.observe(refresh);
    mesh.yWinner.observe(refresh);
    refresh();
    return () => {
      mesh.yClaims.unobserve(refresh);
      mesh.yWinner.unobserve(refresh);
    };
  }, [mesh]);

  const claimedFlags = card.map((item) => item === "FREE" || item in claims);

  // Detect a win
  useEffect(() => {
    if (!mesh || winner) return;
    if (card.length === 0) return;
    if (isWin(claimedFlags)) {
      mesh.yWinner.set("first", { name: myName });
    }
  }, [mesh, winner, claimedFlags, card.length, myName]);

  const onClaim = (item: string) => {
    if (!mesh) return;
    if (item === "FREE") return;
    if (item in claims) return;
    mesh.yClaims.set(item, { by: myName, at: Date.now() });
    haptic.vibrate(15);
  };

  const onUnclaim = (item: string) => {
    if (!mesh) return;
    if (claims[item]?.by !== myName) return;
    mesh.yClaims.delete(item);
  };

  const onReset = () => {
    if (!mesh) return;
    mesh.room.doc.transact(() => {
      mesh.yClaims.clear();
      mesh.yWinner.clear();
    });
  };

  if (!armed) {
    return (
      <div className="bingo-arm">
        <h1>mesh-carpool-bingo</h1>
        <p>
          Bingo for the road. Every phone gets a card of its own. You see something that is on it?
          Tap it, and it counts on every phone in the car. The first full line wins the snacks.
        </p>
        <label className="bingo-arm-name">
          Your name
          <input
            value={typedName}
            onChange={(e) => onMyNameChange(e.target.value)}
            maxLength={32}
            autoComplete="nickname"
          />
        </label>
        <button type="button" className="bingo-arm-button" onClick={() => setArmed(true)}>
          Get my card as <strong>{myName}</strong>
        </button>
      </div>
    );
  }

  return (
    <div className="bingo-stage">
      <div className="bingo-hud">
        <span>{myName}</span>
        <span>{Object.keys(claims).length} spotted in the car</span>
      </div>

      <div className="bingo-grid">
        {card.map((item, i) => {
          const claim = claims[item];
          const claimed = claimedFlags[i];
          const mine = claim?.by === myName;
          return (
            <button
              key={i}
              type="button"
              className={`bingo-cell ${claimed ? "claimed" : ""} ${mine ? "mine" : ""} ${item === "FREE" ? "free" : ""}`}
              onClick={() => (mine ? onUnclaim(item) : onClaim(item))}
              disabled={item === "FREE"}
            >
              <span className="bingo-cell-label">{item}</span>
              {claimed && item !== "FREE" && claim && (
                <span className="bingo-cell-claimer">{claim.by}</span>
              )}
            </button>
          );
        })}
      </div>

      {winner && (
        <div className="bingo-winner">
          <h2>🎉 {winner} wins!</h2>
          <p>5 in a line. Snacks at the next stop.</p>
          <button type="button" onClick={onReset}>
            New round
          </button>
        </div>
      )}

      <button type="button" className="bingo-reset" onClick={onReset}>
        Reset round
      </button>
    </div>
  );
}
