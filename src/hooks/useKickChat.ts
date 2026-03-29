import { useState, useEffect, useCallback, useRef } from 'react';

interface KickBadge {
  type: string;
  text: string;
  active: boolean;
}

interface KickMessage {
  username: string;
  message: string;
  timestamp: number;
  avatar?: string;
  color?: string;
  badges?: KickBadge[];
}

export function useKickChat(channelName: string, onMessage: (username: string, message: string, identity?: { avatar?: string, color?: string, badges?: KickBadge[] }) => void) {
  const [isConnected, setIsConnected] = useState(false);
  const [messages, setMessages] = useState<KickMessage[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const onMessageRef = useRef(onMessage);

  // Update ref whenever onMessage changes
  useEffect(() => {
    onMessageRef.current = onMessage;
  }, [onMessage]);

  const connect = useCallback(async () => {
    if (!channelName) return;
    
    if (wsRef.current) {
      wsRef.current.close();
    }

    try {
      const kickWSUri = "wss://ws-us2.pusher.com/app/32cbd69e4b950bf97679?protocol=7&client=js&version=7.6.0&flash=false";
      const ws = new WebSocket(kickWSUri);
      wsRef.current = ws;

      ws.addEventListener("open", async () => {
        try {
          let chatroomId: string | null = null;
          
          // 1. Try internal server proxy with a short timeout
          try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 2000);
            const res = await fetch(`/api/kick-channel/${channelName.toLowerCase()}`, { signal: controller.signal });
            clearTimeout(timeout);
            if (res.ok) {
              const data = await res.json();
              chatroomId = data.chatroom?.id || data.id;
            }
          } catch (e) {
            // Silent fail for internal proxy, we'll try public proxies next
          }

          // 2. Fallback to public proxies in PARALLEL for maximum speed
          if (!chatroomId) {
            const publicProxies = [
              `https://corsproxy.io/?${encodeURIComponent(`https://kick.com/api/v2/channels/${channelName.toLowerCase()}`)}`,
              `https://api.allorigins.win/raw?url=${encodeURIComponent(`https://kick.com/api/v2/channels/${channelName.toLowerCase()}`)}`,
              `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(`https://kick.com/api/v2/channels/${channelName.toLowerCase()}`)}`
            ];

            try {
              chatroomId = await Promise.any(publicProxies.map(async (url) => {
                const controller = new AbortController();
                const timeout = setTimeout(() => controller.abort(), 6000);
                try {
                  const res = await fetch(url, { signal: controller.signal });
                  clearTimeout(timeout);
                  if (res.ok) {
                    const text = await res.text();
                    // Try JSON
                    try {
                      const data = JSON.parse(text);
                      const id = data.chatroom?.id || data.id;
                      if (id) return id;
                    } catch (e) {}
                    
                    // Try HTML Scraping for chatroom ID
                    const chatroomMatch = text.match(/"chatroom":\s*{\s*"id":\s*(\d+)/);
                    if (chatroomMatch?.[1]) return chatroomMatch[1];
                    
                    const idMatch = text.match(/"id":\s*(\d+)/);
                    if (idMatch?.[1]) return idMatch[1];
                  }
                } catch (e) {
                  // Ignore individual proxy failures
                }
                throw new Error("Proxy failed");
              }));
            } catch (e) {
              if (channelName.length >= 3) {
                console.warn("All public proxies failed to find chatroom ID");
              }
            }
          }
          
          if (!chatroomId) {
            throw new Error("Could not find chatroom ID after all attempts");
          }

          ws.send(JSON.stringify({
            event: "pusher:subscribe",
            data: {
              auth: "",
              channel: `chatrooms.${chatroomId}.v2`,
            },
          }));

          setIsConnected(true);
          console.log("Connected to Kick chat:", channelName);
        } catch (err) {
          console.error("Failed to get channel info:", err);
        }
      });

      ws.addEventListener("message", (event) => {
        const data = JSON.parse(event.data);

        if (data.event === "App\\Events\\ChatMessageEvent") {
          const msg = JSON.parse(data.data);
          const username = msg.sender.username;
          const content = msg.content;
          const avatar = msg.sender.identity?.profile_pic || msg.sender.profile_pic;
          const color = msg.sender.identity?.color;
          const badges = msg.sender.identity?.badges;

          setMessages(prev => [{ 
            username, 
            message: content, 
            timestamp: Date.now(), 
            avatar,
            color,
            badges
          }, ...prev].slice(0, 50));
          onMessageRef.current(username, content, { avatar, color, badges });
        }
      });

      ws.addEventListener("close", () => {
        setIsConnected(false);
        console.log("Disconnected from Kick chat");
      });

    } catch (err) {
      console.error("WebSocket connection error:", err);
    }
  }, [channelName]);

  const disconnect = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setIsConnected(false);
  }, []);

  return { isConnected, messages, connect, disconnect };
}
