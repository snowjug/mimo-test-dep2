import { useState, useEffect, useCallback, useMemo } from "react";
import api from "../api";
import { toPrinterStatuses, type OutageResponse } from "./printer-status";

export function useKioskOutage() {
  const [data, setData] = useState<OutageResponse>({});
  const [loading, setLoading] = useState(true);
  const [subscribing, setSubscribing] = useState(false);
  const [subscribedEmail, setSubscribedEmail] = useState<string | null>(null);

  const fetchOutages = useCallback(async () => {
    try {
      const res = await api.get<OutageResponse>("/api/kiosk-outages");
      if (res.data) setData(res.data);
    } catch (err) {
      // Gracefully fall back to normal operational state if offline
      console.warn("[USE-KIOSK-OUTAGE] Could not fetch outage status, defaulting to normal:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchOutages();
    // Poll every 30s to catch admin toggles dynamically without reloading the page
    const interval = setInterval(fetchOutages, 30000);
    return () => clearInterval(interval);
  }, [fetchOutages]);

  const printers = useMemo(() => toPrinterStatuses(data), [data]);

  const subscribeEmail = async (email: string, scope = "all") => {
    if (!email || !email.includes("@")) {
      throw new Error("Please enter a valid email address");
    }
    setSubscribing(true);
    try {
      const res = await api.post<{ success: boolean; message: string }>("/api/notify-when-available", { email, scope });
      setSubscribedEmail(email);
      return res.data;
    } finally {
      setSubscribing(false);
    }
  };

  return {
    printers,
    allDown: printers.every((p) => p.down),
    customNotice: data.customNotice || "",
    loading,
    refresh: fetchOutages,
    subscribeEmail,
    subscribing,
    subscribedEmail,
  };
}
