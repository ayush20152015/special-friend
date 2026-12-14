import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { MAX_MESSAGE_LENGTH, type ChatMessage } from "@sf/shared";
import { api, ApiRequestError, hasSession, logout } from "./src/api";
import { AuthScreen } from "./src/AuthScreen";
import { SettingsScreen } from "./src/SettingsScreen";
import { Avatar } from "./src/Avatar";
import { colors } from "./src/theme";

type LoadState = { kind: "loading" } | { kind: "ready" } | { kind: "error"; message: string };

export default function App() {
  const [signedIn, setSignedIn] = useState(hasSession);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [characterName, setCharacterName] = useState("Special Friend");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [typing, setTyping] = useState(false);
  // Set when the user message was saved but the reply failed; offers a retry.
  const [replyError, setReplyError] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  /** One-time notice that personalization is on. */
  const [personalizationNotice, setPersonalizationNotice] = useState(false);
  const listRef = useRef<FlatList<ChatMessage>>(null);

  const start = useCallback(async () => {
    setLoad({ kind: "loading" });
    try {
      const { conversation } = await api.conversation();
      const { messages } = await api.messages(conversation.id);
      setConversationId(conversation.id);
      setCharacterName(conversation.characterName);
      setMessages(messages);
      api.preferences().then((p) => setPersonalizationNotice(!!p.preferences.personalizationNoticePending)).catch(() => {});
      setReplyError(messages.at(-1)?.role === "user" ? "She hasn't replied to your last message." : null);
      setLoad({ kind: "ready" });
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 401) {
        // Expired or invalid session.
        logout();
        setAuthNotice("Please log in again.");
        setSignedIn(false);
        return;
      }
      setLoad({ kind: "error", message: e instanceof ApiRequestError ? e.message : "Something went wrong" });
    }
  }, []);

  useEffect(() => {
    if (signedIn) start();
  }, [signedIn, start]);

  const onAuthed = () => {
    setAuthNotice(null);
    setMessages([]);
    setSignedIn(true);
  };

  const signOut = () => {
    logout();
    setShowSettings(false);
    setConversationId(null);
    setMessages([]);
    setSignedIn(false);
  };

  const send = async () => {
    const content = draft.trim();
    if (!content || !conversationId || typing) return;
    const tempId = `temp-${Date.now()}`;
    setMessages((m) => [...m, { id: tempId, role: "user", content, createdAt: new Date().toISOString() }]);
    setDraft("");
    setReplyError(null);
    setTyping(true);
    try {
      const { userMessage, reply } = await api.send(conversationId, content);
      setMessages((m) => [...m.filter((x) => x.id !== tempId), userMessage, reply]);
    } catch (e) {
      const err = e instanceof ApiRequestError ? e : null;
      if (err?.status === 401) {
        setMessages((m) => m.filter((x) => x.id !== tempId));
        logout();
        setAuthNotice("Your session expired. Please log in again.");
        setSignedIn(false);
        return;
      }
      if (err && err.code.startsWith("llm_")) {
        // The server saved the message; only the reply failed.
        setReplyError(err.message);
      } else {
        // Message did not reach the server: take it back out and restore the draft.
        setMessages((m) => m.filter((x) => x.id !== tempId));
        setDraft(content);
        setReplyError(err?.message ?? "Message not sent");
      }
    } finally {
      setTyping(false);
    }
  };

  const retry = async () => {
    if (!conversationId) return;
    setReplyError(null);
    setTyping(true);
    try {
      const { reply } = await api.retry(conversationId);
      setMessages((m) => [...m, reply]);
    } catch (e) {
      setReplyError(e instanceof ApiRequestError ? e.message : "Still couldn't reply");
    } finally {
      setTyping(false);
    }
  };

  const canRetry = replyError !== null && messages.at(-1)?.role === "user" && !messages.at(-1)!.id.startsWith("temp-");

  return (
    <View style={styles.page}>
    <SafeAreaView style={styles.root}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <View style={styles.headerRow}>
          {signedIn && <Avatar name={characterName} size={42} />}
          <Text style={styles.title} accessibilityRole="header">{characterName}</Text>
        </View>
        {signedIn && (
          <View style={styles.headerActions}>
            <Pressable onPress={() => setShowSettings((s) => !s)} accessibilityRole="button">
              <Text style={styles.signOutText}>{showSettings ? "Chat" : "Settings"}</Text>
            </Pressable>
            <Pressable onPress={signOut} accessibilityRole="button">
              <Text style={styles.signOutText}>Log out</Text>
            </Pressable>
          </View>
        )}
      </View>

      {!signedIn ? (
        <AuthScreen onAuthed={onAuthed} notice={authNotice} />
      ) : showSettings ? (
        <SettingsScreen
          characterName={characterName}
          onClose={() => setShowSettings(false)}
          onAccountDeleted={() => {
            signOut();
            setAuthNotice("Your account was deleted.");
          }}
        />
      ) : load.kind === "loading" ? (
        <ActivityIndicator style={styles.flex} color={colors.accent} accessibilityLabel="Loading conversation" />
      ) : load.kind === "error" ? (
        <View style={styles.center}>
          <Text style={styles.errorText}>{load.message}</Text>
          <Pressable style={styles.button} onPress={start} accessibilityRole="button">
            <Text style={styles.buttonText}>Try again</Text>
          </Pressable>
        </View>
      ) : (
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          {personalizationNotice && (
            <View style={styles.notice} accessibilityLiveRegion="polite">
              <Text style={styles.noticeText}>
                {characterName} can suggest things to remember from your chats (like your favourite food or exam dates) for a
                better experience. Nothing is saved unless you keep it in Settings.
              </Text>
              <View style={styles.noticeRow}>
                <Pressable
                  onPress={() => {
                    setPersonalizationNotice(false);
                    api.ackPersonalizationNotice().catch(() => {});
                  }}
                  accessibilityRole="button"
                >
                  <Text style={styles.noticeButton}>OK</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setPersonalizationNotice(false);
                    api.updatePreferences({ personalization: false }).catch(() => {});
                  }}
                  accessibilityRole="button"
                >
                  <Text style={styles.noticeButton}>Turn off</Text>
                </Pressable>
              </View>
            </View>
          )}
          <FlatList
            ref={listRef}
            style={styles.flex}
            contentContainerStyle={messages.length === 0 ? styles.center : styles.list}
            data={messages}
            keyExtractor={(m) => m.id}
            onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
            ListEmptyComponent={<Text style={styles.empty}>Say hi to {characterName} 👋</Text>}
            renderItem={({ item }) =>
              item.role === "user" ? (
                <View style={[styles.bubble, styles.mine]}>
                  <Text style={styles.mineText}>{item.content}</Text>
                </View>
              ) : (
                <View style={styles.theirsRow}>
                  <Avatar name={characterName} size={28} />
                  <View style={[styles.bubble, styles.theirs]}>
                    <Text style={styles.theirsText}>{item.content}</Text>
                  </View>
                </View>
              )
            }
            ListFooterComponent={
              <>
                {typing && <Text style={styles.typing} accessibilityLiveRegion="polite">{characterName} is typing…</Text>}
                {replyError && (
                  <View style={styles.errorRow} accessibilityLiveRegion="polite">
                    <Text style={styles.errorText}>{replyError}</Text>
                    {canRetry && (
                      <Pressable onPress={retry} accessibilityRole="button" accessibilityLabel="Retry reply">
                        <Text style={styles.retry}>Retry</Text>
                      </Pressable>
                    )}
                  </View>
                )}
              </>
            }
          />

          <View style={styles.composer}>
            <TextInput
              style={styles.input}
              value={draft}
              onChangeText={setDraft}
              placeholder="Message…"
              placeholderTextColor={colors.textMuted}
              maxLength={MAX_MESSAGE_LENGTH}
              multiline
              accessibilityLabel="Message input"
            />
            <Pressable
              style={[styles.button, (!draft.trim() || typing) && styles.disabled]}
              onPress={send}
              disabled={!draft.trim() || typing}
              accessibilityRole="button"
              accessibilityLabel="Send message"
            >
              <Text style={styles.buttonText}>Send</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      )}
    </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { margin: 8, padding: 10, borderRadius: 10, backgroundColor: colors.noticeBg, gap: 6 },
  noticeText: { color: colors.text, fontSize: 13, lineHeight: 18 },
  noticeRow: { flexDirection: "row", gap: 18, justifyContent: "flex-end" },
  noticeButton: { color: colors.accent, fontWeight: "600" },
  // Full-page background; on wide screens (web) the chat column is centered and capped at 720px.
  page: { flex: 1, alignSelf: "stretch", backgroundColor: colors.bg, alignItems: "center" },
  root: { flex: 1, width: "100%", maxWidth: 720, backgroundColor: colors.bg },
  flex: { flex: 1 },
  center: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  headerActions: { position: "absolute", right: 16, top: 22, flexDirection: "row", gap: 18 },
  signOutText: { color: colors.accent, fontWeight: "600" },
  header: { paddingHorizontal: 16, paddingVertical: 10, backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  title: { fontSize: 20, fontWeight: "700", color: colors.text },
  list: { padding: 12, gap: 8 },
  empty: { fontSize: 16, color: colors.textMuted },
  bubble: { maxWidth: "80%", paddingVertical: 8, paddingHorizontal: 12, borderRadius: 16 },
  mine: { alignSelf: "flex-end", backgroundColor: colors.accent, borderBottomRightRadius: 4 },
  theirsRow: { flexDirection: "row", alignItems: "flex-end", gap: 8, alignSelf: "flex-start", maxWidth: "85%" },
  theirs: { backgroundColor: colors.bubbleTheirs, borderBottomLeftRadius: 4, flexShrink: 1, maxWidth: "100%" },
  mineText: { color: colors.onAccent, fontSize: 16 },
  theirsText: { color: colors.text, fontSize: 16 },
  typing: { color: colors.textMuted, fontStyle: "italic", marginTop: 4 },
  errorRow: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 6 },
  errorText: { color: colors.error, fontSize: 14, textAlign: "center" },
  retry: { color: colors.accent, fontWeight: "700", fontSize: 14 },
  composer: { flexDirection: "row", alignItems: "flex-end", padding: 8, gap: 8, backgroundColor: colors.surface, borderTopWidth: 1, borderColor: colors.border },
  input: { flex: 1, minHeight: 44, maxHeight: 120, backgroundColor: colors.bg, color: colors.text, borderRadius: 22, paddingHorizontal: 14, paddingVertical: 10, fontSize: 16, borderWidth: 1, borderColor: colors.border },
  button: { height: 44, paddingHorizontal: 18, borderRadius: 22, backgroundColor: colors.accent, justifyContent: "center" },
  disabled: { opacity: 0.4 },
  buttonText: { color: colors.onAccent, fontWeight: "600", fontSize: 16 },
});
