/* eslint-disable no-console */
import React, {
  createContext,
  useContext,
  useState,
  useRef,
  useEffect,
  ReactNode,
} from "react";
import { Client, IMessage, StompSubscription } from "@stomp/stompjs";
import AsyncStorage from "@react-native-async-storage/async-storage";

// --------------------------------------------------
// TYPES
// --------------------------------------------------
interface WebSocketContextType {
  isConnected: boolean;
  placeBid: (userData: BidUserData) => Promise<any>;
  getLiveCars: () => void;
  liveCars: Car[];
  bidUpdates: Bid[];
  client: Client | null;
  subscriptions: React.MutableRefObject<Record<string, StompSubscription>>;
  connectWebSocket: (authToken?: string) => void;
  disconnectWebSocket: () => void;
  isAuthenticated: boolean;
  connectionError: string | null;
  connectionStatus: string;
  clearError: () => void;
  reconnectManually: () => void;
}

interface WebSocketProviderProps {
  children: ReactNode;
}

interface BidUserData {
  userId: string;
  bidCarId: string;
  amount: number;
}

interface Car {
  id?: string;
  bidCarId: string;
  make: string;
  model: string;
  city: string;
  currentBid: number;
  [key: string]: any;
}

interface Bid {
  placedBidId: number | null;
  userId: string;
  bidCarId: string;
  amount: number;
  dateTime: string;
}

// --------------------------------------------------
// LOCAL SERVER CONFIGURATION
// --------------------------------------------------
const LOCAL_IP = "192.168.1.26"; // Your system IP
const BACKEND_PORT = "8086"; // Spring Boot port
const WS_URL = `ws://${LOCAL_IP}:${BACKEND_PORT}/Aucbidding/websocket`;

const TOKEN_KEY = "auth_token";
const RECONNECT_DELAY_BASE = 3000;
const MAX_RECONNECT_ATTEMPTS = 5;
const HEARTBEAT_INTERVAL = 15000;
const SUBSCRIPTION_DELAY = 1200;

// --------------------------------------------------
const WebSocketContext = createContext<WebSocketContextType | null>(null);

// --------------------------------------------------
// MAIN PROVIDER
// --------------------------------------------------
export const WebSocketProvider: React.FC<WebSocketProviderProps> = ({
  children,
}) => {
  const [isConnected, setIsConnected] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<string>(
    "disconnected"
  );
  const [client, setClient] = useState<Client | null>(null);
  const [liveCars, setLiveCars] = useState<Car[]>([]);
  const [bidUpdates, setBidUpdates] = useState<Bid[]>([]);

  const subscriptions = useRef<Record<string, StompSubscription>>({});
  const stompClientRef = useRef<Client | null>(null);
  const reconnectAttempts = useRef(0);
  const isConnecting = useRef(false);
  const authTokenRef = useRef<string | null>(null);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const heartbeatRef = useRef<NodeJS.Timeout | null>(null);

  // --------------------------------------------------
  useEffect(() => {
    loadStoredToken();
    console.log("🌍 Environment: LOCAL DEVELOPMENT SERVER");
    console.log(`🔗 WebSocket URL: ${WS_URL}`);
    console.log(`📱 Ensure phone and computer are on same WiFi network`);
    return () => cleanupConnections();
  }, []);

  const loadStoredToken = async () => {
    try {
      const token = await AsyncStorage.getItem(TOKEN_KEY);
      if (token) {
        authTokenRef.current = token;
        console.log("✅ Loaded auth token from storage");
      } else {
        console.log("ℹ️ No stored token found");
      }
    } catch (e) {
      console.error("❌ Error loading token:", e);
    }
  };

  // --------------------------------------------------
  const connectWebSocket = async (authToken?: string) => {
    if (authToken) {
      console.log("💾 Saving new auth token");
      authTokenRef.current = authToken;
      await AsyncStorage.setItem(TOKEN_KEY, authToken);
    }

    if (isConnecting.current) {
      console.log("⏳ Connection already in progress...");
      return;
    }

    if (stompClientRef.current?.connected) {
      console.log("🟢 Already connected to WebSocket");
      getLiveCars();
      return;
    }

    console.log(`🔌 Initiating WebSocket connection to: ${WS_URL}`);
    isConnecting.current = true;
    setConnectionStatus("connecting");
    setConnectionError(null);
    setupClient();
  };

  // --------------------------------------------------
  const setupClient = () => {
    console.log("🛠 Setting up STOMP client...");

    if (stompClientRef.current) {
      try {
        stompClientRef.current.deactivate();
      } catch (e) {
        console.log("Deactivation cleanup (safe to ignore)");
      }
    }

    const stompClient = new Client({
      // ✅ FIX: use webSocketFactory instead of brokerURL for React Native
      webSocketFactory: () => new WebSocket(WS_URL),

      connectHeaders: authTokenRef.current
        ? { Authorization: `Bearer ${authTokenRef.current}` }
        : {},
      reconnectDelay: 0,
      heartbeatIncoming: 10000,
      heartbeatOutgoing: 10000,
      debug: (msg) => console.log("🔧 STOMP Debug:", msg),

      onConnect: (frame) => {
        console.log("✅ STOMP CONNECTED successfully!");
        console.log("📋 Connection frame:", frame.command);
        setIsConnected(true);
        setConnectionStatus("connected");
        setIsAuthenticated(true);
        setConnectionError(null);
        isConnecting.current = false;
        reconnectAttempts.current = 0;

        subscribeToTopics(stompClient);
        startHeartbeat();

        setTimeout(() => {
          console.log("📤 Requesting live cars from server...");
          getLiveCars();
        }, SUBSCRIPTION_DELAY);
      },

      onDisconnect: () => {
        console.warn("⚠️ WebSocket disconnected");
        setIsConnected(false);
        setConnectionStatus("disconnected");
        stopHeartbeat();
        handleReconnect();
      },

      onStompError: (frame) => {
        console.error("❌ STOMP Protocol Error:");
        console.error("   Message:", frame.headers["message"]);
        console.error("   Body:", frame.body);
        setConnectionError(`STOMP Error: ${frame.headers["message"]}`);
        setIsConnected(false);
        handleReconnect();
      },

      onWebSocketError: (event) => {
        console.error("❌ WebSocket Error:", event);
        console.error(`   Cannot connect to: ${WS_URL}`);
        console.error("   Troubleshooting:");
        console.error("   1️⃣ Is Spring Boot running on port", BACKEND_PORT, "?");
        console.error("   2️⃣ Are phone & computer on same WiFi?");
        console.error("   3️⃣ Check firewall/antivirus rules.");
        setConnectionError("Connection failed. Check backend/network.");
        setIsConnected(false);
        handleReconnect();
      },

      onWebSocketClose: (event) => {
        console.warn("⚠️ WebSocket closed");
        console.warn("   Code:", event.code);
        console.warn("   Reason:", event.reason || "No reason provided");
        setIsConnected(false);
        stopHeartbeat();
        handleReconnect();
      },
    });

    stompClientRef.current = stompClient;
    setClient(stompClient);

    try {
      stompClient.activate();
      console.log("🚀 STOMP client activated");
    } catch (e) {
      console.error("❌ Failed to activate STOMP client:", e);
      setConnectionError("Failed to start connection");
      isConnecting.current = false;
    }
  };

  // --------------------------------------------------
  const subscribeToTopics = (client: Client) => {
    console.log("📡 Subscribing to WebSocket topics...");

    Object.values(subscriptions.current).forEach((sub) => {
      try {
        sub.unsubscribe();
      } catch {}
    });
    subscriptions.current = {};

    try {
      const liveCarsSub = client.subscribe("/topic/liveCars", (msg: IMessage) => {
        try {
          console.log("📥 Received liveCars message");
          const data = JSON.parse(msg.body);
          let cars: Car[] = [];

          if (Array.isArray(data)) {
            cars = data;
          } else if (data?.object) {
            cars = Array.isArray(data.object) ? data.object : [];
          } else if (data?.data) {
            cars = Array.isArray(data.data) ? data.data : [];
          }

          console.log(`✅ Received ${cars.length} live cars`);
          if (cars.length > 0) {
            console.log("🚗 Sample car:", cars[0]);
          }
          setLiveCars(cars);
        } catch (e) {
          console.error("❌ Error parsing liveCars:", e);
          console.log("Raw message:", msg.body?.substring(0, 200));
        }
      });
      subscriptions.current["/topic/liveCars"] = liveCarsSub;
      console.log("✅ Subscribed to /topic/liveCars");

      const bidsSub = client.subscribe("/topic/bids", (msg: IMessage) => {
        try {
          const bid = JSON.parse(msg.body);
          console.log("💰 New bid received:", bid);
          setBidUpdates((prev) => [bid, ...prev.slice(0, 50)]);
        } catch (e) {
          console.error("❌ Error parsing bid update:", e);
        }
      });
      subscriptions.current["/topic/bids"] = bidsSub;
      console.log("✅ Subscribed to /topic/bids");
    } catch (e) {
      console.error("❌ Subscription failed:", e);
      setConnectionError("Failed to subscribe to updates");
    }
  };

  // --------------------------------------------------
  const getLiveCars = () => {
    if (!stompClientRef.current?.connected) {
      console.warn("⚠️ Cannot fetch live cars - not connected");
      return;
    }

    try {
      console.log("📤 Sending /app/liveCars request");
      stompClientRef.current.publish({
        destination: "/app/liveCars",
        body: "",
        headers: authTokenRef.current
          ? { Authorization: `Bearer ${authTokenRef.current}` }
          : {},
      });
      console.log("✅ /app/liveCars request sent");
    } catch (e) {
      console.error("❌ Error sending live cars request:", e);
    }
  };

  // --------------------------------------------------
  const placeBid = async (userData: BidUserData): Promise<any> => {
    if (!stompClientRef.current?.connected) {
      const error = "WebSocket not connected. Cannot place bid.";
      console.error("❌", error);
      return Promise.reject(new Error(error));
    }

    const bid = {
      placedBidId: null,
      userId: userData.userId,
      bidCarId: userData.bidCarId,
      amount: userData.amount,
      dateTime: new Date().toISOString(),
    };

    try {
      console.log("📤 Placing bid:", bid);
      stompClientRef.current.publish({
        destination: "/app/placeBid",
        body: JSON.stringify(bid),
        headers: authTokenRef.current
          ? { Authorization: `Bearer ${authTokenRef.current}` }
          : {},
      });
      console.log("✅ Bid sent successfully");
      return Promise.resolve({ status: "success", bid });
    } catch (e) {
      console.error("❌ Error placing bid:", e);
      return Promise.reject(e);
    }
  };

  // --------------------------------------------------
  const startHeartbeat = () => {
    stopHeartbeat();
    console.log("💓 Starting heartbeat monitor");
    heartbeatRef.current = setInterval(() => {
      if (!stompClientRef.current?.connected) {
        console.warn("💔 Heartbeat lost — reconnecting");
        stopHeartbeat();
        handleReconnect();
      }
    }, HEARTBEAT_INTERVAL);
  };

  const stopHeartbeat = () => {
    if (heartbeatRef.current) {
      clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
      console.log("💔 Heartbeat stopped");
    }
  };

  // --------------------------------------------------
  const handleReconnect = () => {
    setIsConnected(false);
    setConnectionStatus("reconnecting");
    isConnecting.current = false;

    if (reconnectAttempts.current >= MAX_RECONNECT_ATTEMPTS) {
      console.error("🛑 Max reconnection attempts reached");
      setConnectionError("Unable to reconnect after multiple attempts");
      setConnectionStatus("failed");
      return;
    }

    const delay = Math.min(
      RECONNECT_DELAY_BASE * Math.pow(2, reconnectAttempts.current),
      30000
    );
    reconnectAttempts.current++;

    console.log(`🔄 Reconnecting in ${delay}ms (attempt ${reconnectAttempts.current})`);
    if (reconnectTimeoutRef.current)
      clearTimeout(reconnectTimeoutRef.current);

    reconnectTimeoutRef.current = setTimeout(() => {
      console.log("🔄 Attempting reconnection...");
      connectWebSocket();
    }, delay);
  };

  // --------------------------------------------------
  const cleanupConnections = () => {
    console.log("🧹 Cleaning up WebSocket...");
    stopHeartbeat();
    Object.values(subscriptions.current).forEach((sub) => {
      try {
        sub.unsubscribe();
      } catch {}
    });
    subscriptions.current = {};

    if (stompClientRef.current) {
      try {
        stompClientRef.current.deactivate();
      } catch {}
    }

    if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
    isConnecting.current = false;
    console.log("✅ Cleanup complete");
  };

  const disconnectWebSocket = () => {
    console.log("🔌 Disconnecting WebSocket manually");
    cleanupConnections();
    setIsConnected(false);
    setIsAuthenticated(false);
    setConnectionStatus("disconnected");
    setClient(null);
    setLiveCars([]);
    setBidUpdates([]);
    reconnectAttempts.current = 0;
  };

  const reconnectManually = () => {
    console.log("🔁 Manual reconnection triggered");
    reconnectAttempts.current = 0;
    setConnectionError(null);
    disconnectWebSocket();
    setTimeout(() => connectWebSocket(), 500);
  };

  // --------------------------------------------------
  const contextValue: WebSocketContextType = {
    isConnected,
    placeBid,
    getLiveCars,
    liveCars,
    bidUpdates,
    client,
    subscriptions,
    connectWebSocket,
    disconnectWebSocket,
    isAuthenticated,
    connectionError,
    connectionStatus,
    clearError: () => setConnectionError(null),
    reconnectManually,
  };

  return (
    <WebSocketContext.Provider value={contextValue}>
      {children}
    </WebSocketContext.Provider>
  );
};

// --------------------------------------------------
// HOOK
// --------------------------------------------------
export const useWebSocket = (): WebSocketContextType => {
  const context = useContext(WebSocketContext);
  if (!context) {
    throw new Error("useWebSocket must be used within WebSocketProvider");
  }
  return context;
};
