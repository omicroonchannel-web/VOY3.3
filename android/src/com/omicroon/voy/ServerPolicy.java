package com.omicroon.voy;

import java.net.URI;
import java.util.Locale;

/**
 * Белый список серверов, к которым разрешено подключаться приложению.
 * Адрес проверяется по схеме, хосту и порту; путь и параметры не учитываются.
 */
public final class ServerPolicy {
    public static final String OFFICIAL_SERVER = "http://92.248.230.50:3000";

    private static final String[] ALLOWED_ORIGINS = {
            "http://92.248.230.50:3000",
            "http://192.168.0.108:3000"
    };

    private ServerPolicy() {}

    public static boolean isAllowed(String rawUrl) {
        if (rawUrl == null) return false;
        try {
            URI uri = new URI(rawUrl.trim());
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null) return false;
            scheme = scheme.toLowerCase(Locale.ROOT);
            if (!scheme.equals("http") && !scheme.equals("https")) return false;
            int port = uri.getPort();
            if (port < 0) port = scheme.equals("https") ? 443 : 80;
            String origin = scheme + "://" + host.toLowerCase(Locale.ROOT) + ":" + port;
            for (String allowed : ALLOWED_ORIGINS) {
                if (origin.equals(allowed)) return true;
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }
}
