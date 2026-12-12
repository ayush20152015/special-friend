import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { MEMORY_MAX_LENGTH, type MemoryCandidate, type MemoryItem, type Preferences, type RelationshipInfo, type BehaviourPreferences, type UpdateBehaviourProfileRequest } from "@sf/shared";
import { api, ApiRequestError } from "./api";
import { colors } from "./theme";

const errMsg = (e: unknown) => (e instanceof ApiRequestError ? e.message : "Something went wrong");
const deviceTimezone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return null;
  }
};

/** Same rules in practice? Compares UTC offsets across a year, so aliases like Asia/Calcutta = Asia/Kolkata. */
function sameZone(a: string, b: string) {
  if (a === b) return true;
  try {
    const fmt = (tz: string, d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
    const year = new Date().getUTCFullYear();
    return [0, 3, 6, 9].every((m) => {
      const d = new Date(Date.UTC(year, m, 15, 12));
      return fmt(a, d) === fmt(b, d);
    });
  } catch {
    return false;
  }
}

/** A button that asks for a second tap before doing something destructive (works on web and native). */
function ConfirmButton({ label, confirmLabel, onConfirm, danger }: { label: string; confirmLabel: string; onConfirm: () => void; danger?: boolean }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => (armed ? (setArmed(false), onConfirm()) : setArmed(true))}
      style={[styles.smallButton, (danger || armed) && styles.dangerButton]}
    >
      <Text style={[styles.smallButtonText, (danger || armed) && styles.dangerText]}>{armed ? confirmLabel : label}</Text>
    </Pressable>
  );
}

function Choice<T extends string | number>({ label, options, value, onPick }: { label: string; options: Array<[T, string]>; value: T; onPick: (v: T) => void }) {
  return (
    <View style={{ marginTop: 8 }}>
      <Text style={styles.body}>{label}</Text>
      <View style={styles.rowWrap}>
        {options.map(([v, text]) => (
          <Pressable
            key={String(v)}
            style={[styles.smallButton, v === value && styles.primary]}
            onPress={() => onPick(v)}
            accessibilityRole="button"
            accessibilityState={{ selected: v === value }}
          >
            <Text style={styles.smallButtonText}>{text}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">{title}</Text>
      {children}
    </View>
  );
}

export function SettingsScreen({ characterName, onClose, onAccountDeleted }: { characterName: string; onClose: () => void; onAccountDeleted: () => void }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [candidates, setCandidates] = useState<MemoryCandidate[]>([]);
  const [relationship, setRelationship] = useState<RelationshipInfo | null>(null);
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [style, setStyle] = useState<BehaviourPreferences | null>(null);
  const [newMemory, setNewMemory] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [m, r, p, c, b] = await Promise.all([api.memories(), api.relationship(), api.preferences(), api.candidates(), api.behaviourProfile()]);
      setStyle(b.profile.preferences);
      setMemories(m.memories);
      setCandidates(c.candidates);
      setRelationship(r.relationship);
      setPrefs(p.preferences);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const run = async (fn: () => Promise<void>, ok?: string) => {
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (ok) setNotice(ok);
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const addMemory = () =>
    run(async () => {
      const text = newMemory.trim();
      if (text.length < 2) return;
      const { memory } = await api.addMemory(text);
      setMemories((m) => [...m.filter((x) => x.id !== memory.id), memory]);
      setNewMemory("");
    }, "Saved.");

  const saveEdit = () =>
    run(async () => {
      if (!editing) return;
      const { memory } = await api.editMemory(editing.id, editing.text.trim());
      setMemories((m) => m.map((x) => (x.id === memory.id ? memory : x)));
      setEditing(null);
    }, "Updated.");

  const relAction = (a: "slow-down" | "reset" | "pause" | "resume", ok: string) =>
    run(async () => setRelationship((await api.relationshipAction(a)).relationship), ok);

  const setStylePref = (patch: UpdateBehaviourProfileRequest) =>
    run(async () => setStyle((await api.updateBehaviourProfile(patch)).profile.preferences), "Reply style saved.");
  const humourLevel = (h: number) => (h < 0.35 ? 0.2 : h > 0.65 ? 0.8 : 0.5);

  const tz = deviceTimezone();

  if (loading) return <ActivityIndicator style={{ flex: 1 }} color={colors.accent} accessibilityLabel="Loading settings" />;

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.container}>
      <Pressable onPress={onClose} accessibilityRole="button" style={styles.back}>
        <Text style={styles.link}>← Back to chat</Text>
      </Pressable>
      {error && <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>}
      {notice && <Text style={styles.notice} accessibilityLiveRegion="polite">{notice}</Text>}

      <Section title="What she remembers about you">
        <Text style={styles.help}>
          Only things you ask her to remember (say "remember that…" in chat, or add one here) and suggestions you keep.
          Review, correct or delete anytime.
          Passwords, OTPs and ID numbers are never stored.
        </Text>
        {memories.length === 0 && <Text style={styles.muted}>Nothing yet.</Text>}
        {memories.map((m) =>
          editing?.id === m.id ? (
            <View key={m.id} style={styles.row}>
              <TextInput
                style={[styles.input, { flex: 1 }]}
                value={editing.text}
                onChangeText={(text) => setEditing({ id: m.id, text })}
                maxLength={MEMORY_MAX_LENGTH}
                accessibilityLabel="Edit memory"
                autoFocus
              />
              <Pressable style={styles.smallButton} onPress={saveEdit} accessibilityRole="button">
                <Text style={styles.smallButtonText}>Save</Text>
              </Pressable>
              <Pressable style={styles.smallButton} onPress={() => setEditing(null)} accessibilityRole="button">
                <Text style={styles.smallButtonText}>Cancel</Text>
              </Pressable>
            </View>
          ) : (
            <View key={m.id} style={styles.row}>
              <Text style={styles.memory}>
                {m.text}
                {m.version > 1 && <Text style={styles.muted}> (edited)</Text>}
              </Text>
              <Pressable style={styles.smallButton} onPress={() => setEditing({ id: m.id, text: m.text })} accessibilityRole="button" accessibilityLabel={`Edit ${m.text}`}>
                <Text style={styles.smallButtonText}>Edit</Text>
              </Pressable>
              <Pressable
                style={styles.smallButton}
                onPress={() => run(async () => { await api.deleteMemory(m.id); setMemories((x) => x.filter((y) => y.id !== m.id)); })}
                accessibilityRole="button"
                accessibilityLabel={`Delete ${m.text}`}
              >
                <Text style={styles.smallButtonText}>Delete</Text>
              </Pressable>
            </View>
          ),
        )}
        <View style={styles.row}>
          <TextInput
            style={[styles.input, { flex: 1 }]}
            value={newMemory}
            onChangeText={setNewMemory}
            placeholder="e.g. My exam is on Friday"
            placeholderTextColor={colors.textMuted}
            maxLength={MEMORY_MAX_LENGTH}
            onSubmitEditing={addMemory}
            accessibilityLabel="New memory"
          />
          <Pressable style={[styles.smallButton, styles.primary]} onPress={addMemory} accessibilityRole="button">
            <Text style={styles.primaryText}>Add</Text>
          </Pressable>
        </View>
        {memories.length > 0 && (
          <ConfirmButton
            label="Forget everything"
            confirmLabel="Tap again to delete all"
            onConfirm={() => run(async () => { await api.clearMemories(); setMemories([]); }, "All memories deleted.")}
          />
        )}
      </Section>

      {prefs && (
        <Section title="Suggested memories">
          <Text style={styles.help}>
            If you turn this on, {characterName} occasionally suggests things to remember from your chats (like a favourite
            food or an upcoming exam). Nothing is saved unless you keep it. Passing moods and sensitive details (health,
            religion, money, contact details) are never suggested.
          </Text>
          <Pressable
            style={[styles.smallButton, prefs.personalization && styles.primary]}
            accessibilityRole="switch"
            accessibilityState={{ checked: prefs.personalization }}
            onPress={() =>
              run(async () => setPrefs((await api.updatePreferences({ personalization: !prefs.personalization })).preferences))
            }
          >
            <Text style={prefs.personalization ? styles.primaryText : styles.smallButtonText}>
              {prefs.personalization ? "Suggestions on" : "Suggestions off"}
            </Text>
          </Pressable>
          {candidates.map((c) => (
            <View key={c.id} style={styles.row}>
              <Text style={styles.memory}>
                {c.text}
                {c.replacesMemoryText && <Text style={styles.muted}> (replaces "{c.replacesMemoryText}")</Text>}
              </Text>
              <Pressable
                style={[styles.smallButton, styles.primary]}
                accessibilityRole="button"
                accessibilityLabel={`Keep ${c.text}`}
                onPress={() =>
                  run(async () => {
                    await api.confirmCandidate(c.id);
                    setCandidates((x) => x.filter((y) => y.id !== c.id));
                    setMemories((await api.memories()).memories);
                  }, "Saved.")
                }
              >
                <Text style={styles.primaryText}>Keep</Text>
              </Pressable>
              <Pressable
                style={styles.smallButton}
                accessibilityRole="button"
                accessibilityLabel={`Discard ${c.text}`}
                onPress={() =>
                  run(async () => {
                    await api.rejectCandidate(c.id);
                    setCandidates((x) => x.filter((y) => y.id !== c.id));
                  })
                }
              >
                <Text style={styles.smallButtonText}>Discard</Text>
              </Pressable>
            </View>
          ))}
        </Section>
      )}

      {relationship && (
        <Section title={`You and ${characterName}`}>
          <Text style={styles.body}>{relationship.explanation}</Text>
          <View style={styles.rowWrap}>
            {relationship.stage > 1 && (
              <Pressable style={styles.smallButton} onPress={() => relAction("slow-down", "Taking it slower.")} accessibilityRole="button">
                <Text style={styles.smallButtonText}>Slow down</Text>
              </Pressable>
            )}
            <Pressable
              style={styles.smallButton}
              onPress={() => relAction(relationship.paused ? "resume" : "pause", relationship.paused ? "Resumed." : "Paused.")}
              accessibilityRole="button"
            >
              <Text style={styles.smallButtonText}>{relationship.paused ? "Resume progress" : "Pause progress"}</Text>
            </Pressable>
            <ConfirmButton label="Start over" confirmLabel="Tap again to reset" onConfirm={() => relAction("reset", "Back to getting to know each other.")} />
          </View>
        </Section>
      )}

      {style && (
        <Section title="Reply style">
          <Text style={styles.help}>How {characterName} replies to you. Safety and the relationship stage still come first.</Text>
          <Choice label="Language" value={style.language} onPick={(language) => setStylePref({ language })}
            options={[["auto", "Match me"], ["english", "English"], ["hinglish", "Hinglish"], ["hindi", "हिन्दी"]]} />
          <Choice label="Length" value={style.responseLength} onPick={(responseLength) => setStylePref({ responseLength })}
            options={[["short", "Short"], ["medium", "Medium"], ["long", "Long"]]} />
          <Choice label="Humour" value={humourLevel(style.humour)} onPick={(humour) => setStylePref({ humour })}
            options={[[0.2, "Low"], [0.5, "Medium"], [0.8, "High"]]} />
          <Choice label="Romance" value={style.romance} onPick={(romance) => setStylePref({ romance })}
            options={[["off", "Off"], ["subtle", "Subtle"], ["normal", "Normal"]]} />
        </Section>
      )}

      {prefs && (
        <Section title="Good morning & good night">
          <Text style={styles.help}>
            {characterName} sends good-morning and good-night messages (and an occasional check-in) on Telegram. Set the times there
            with /settings. Never more than 2 in a row without hearing from you, and nothing during quiet hours
            {prefs.quietHours ? ` (${prefs.quietHours.start}–${prefs.quietHours.end})` : ""}.
          </Text>
          <Text style={styles.body}>Timezone for this account: {prefs.timezone}</Text>
          {tz && !sameZone(tz, prefs.timezone) && (
            <Pressable
              style={styles.smallButton}
              onPress={() => run(async () => setPrefs((await api.updatePreferences({ timezone: tz })).preferences), "Timezone updated.")}
              accessibilityRole="button"
            >
              <Text style={styles.smallButtonText}>Use this device's timezone ({tz})</Text>
            </Pressable>
          )}
        </Section>
      )}

      <Section title="Account">
        <Text style={styles.help}>{characterName} is an AI companion. Deleting your account removes your chats, memories and settings permanently.</Text>
        <ConfirmButton
          danger
          label="Delete my account"
          confirmLabel="Tap again to delete everything"
          onConfirm={() => run(async () => { await api.deleteAccount(); onAccountDeleted(); })}
        />
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, gap: 16, paddingBottom: 48 },
  back: { alignSelf: "flex-start" },
  link: { color: colors.accent, fontWeight: "600", fontSize: 15 },
  section: { backgroundColor: colors.surface, borderRadius: 14, padding: 14, gap: 10, borderWidth: 1, borderColor: colors.border },
  sectionTitle: { color: colors.text, fontSize: 17, fontWeight: "700" },
  help: { color: colors.textMuted, fontSize: 14, lineHeight: 20 },
  body: { color: colors.text, fontSize: 15, lineHeight: 21 },
  muted: { color: colors.textMuted, fontStyle: "italic" },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  rowWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  memory: { flex: 1, color: colors.text, fontSize: 15 },
  input: { minHeight: 40, backgroundColor: colors.bg, color: colors.text, borderRadius: 10, paddingHorizontal: 12, fontSize: 15, borderWidth: 1, borderColor: colors.border },
  smallButton: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: colors.border, alignSelf: "flex-start" },
  smallButtonText: { color: colors.text, fontWeight: "600", fontSize: 14 },
  primary: { backgroundColor: colors.accent, borderColor: colors.accent },
  primaryText: { color: colors.onAccent, fontWeight: "600", fontSize: 14 },
  dangerButton: { borderColor: colors.error },
  dangerText: { color: colors.error },
  error: { color: colors.error, fontSize: 14 },
  notice: { color: colors.textMuted, fontSize: 14 },
});
