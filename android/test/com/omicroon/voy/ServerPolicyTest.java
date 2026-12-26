package com.omicroon.voy;

public class ServerPolicyTest {
    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        check(ServerPolicy.isAllowed("http://92.248.230.50:3000"), "official server");
        check(ServerPolicy.isAllowed("http://92.248.230.50:3000/"), "official server with slash");
        check(ServerPolicy.isAllowed("http://92.248.230.50:3000/vabc11111111s"), "page on official server");
        check(ServerPolicy.isAllowed("HTTP://92.248.230.50:3000/"), "case-insensitive scheme");
        check(ServerPolicy.isAllowed("http://192.168.0.108:3000/"), "LAN server from whitelist");

        check(!ServerPolicy.isAllowed("http://evil.example:3000/"), "foreign host");
        check(!ServerPolicy.isAllowed("http://92.248.230.50:3001/"), "foreign port");
        check(!ServerPolicy.isAllowed("https://92.248.230.50:3000/"), "https not in whitelist");
        check(!ServerPolicy.isAllowed("http://92.248.230.50.evil.example:3000/"), "suffix spoof");
        check(!ServerPolicy.isAllowed("http://92.248.230.50:3000@evil.example/"), "userinfo spoof");
        check(!ServerPolicy.isAllowed("javascript:alert(1)"), "javascript scheme");
        check(!ServerPolicy.isAllowed(""), "empty");
        check(!ServerPolicy.isAllowed(null), "null");
        System.out.println("ServerPolicy whitelist checks passed");
    }
}
