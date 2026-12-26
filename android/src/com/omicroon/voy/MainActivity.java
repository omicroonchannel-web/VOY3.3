package com.omicroon.voy;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Нативная Android-оболочка для мессенджера VOY.
 * Загружает веб-приложение в WebView с адреса, который пользователь указал
 * на экране подключения. Адрес сохраняется между запусками приложения.
 */
public class MainActivity extends Activity {
    private static final String PREFS = "voy_prefs";
    private static final String KEY_SERVER = "server_url";
    private static final String DEFAULT_SERVER = ServerPolicy.OFFICIAL_SERVER;
    private static final int FILE_CHOOSER_REQUEST = 4101;

    private static final int COLOR_BG = 0xFF121212;
    private static final int COLOR_PANEL = 0xFF1E1E1E;
    private static final int COLOR_PANEL_2 = 0xFF252525;
    private static final int COLOR_BORDER = 0xFF3A3F4A;
    private static final int COLOR_TEXT = 0xFFE6E8EC;
    private static final int COLOR_MUTED = 0xFF9AA1AB;
    private static final int COLOR_PRIMARY = 0xFF7289DA;
    private static final int COLOR_DANGER = 0xFFE74C3C;

    private SharedPreferences prefs;
    private FrameLayout content;
    private WebView webView;
    private LinearLayout setupView;
    private ScrollView setupScroll;
    private ProgressBar progressBar;
    private EditText urlInput;
    private TextView setupError;
    private Button cancelButton;

    private ValueCallback<Uri[]> pendingFileCallback;
    private String currentServer = "";
    private boolean webVisible = false;
    private boolean pageLoadFailed = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.setStatusBarColor(COLOR_PANEL);
        window.setNavigationBarColor(COLOR_BG);
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        buildUi();

        String saved = prefs.getString(KEY_SERVER, "");
        if (saved != null && !saved.trim().isEmpty()) {
            try {
                String normalized = normalizeServerUrl(saved);
                if (ServerPolicy.isAllowed(normalized)) {
                    currentServer = normalized;
                    loadServer(normalized);
                } else {
                    showSetup("Сохранённый сервер не входит в белый список. Укажите официальный сервер VOY.", false);
                    urlInput.setText(DEFAULT_SERVER);
                    urlInput.setSelection(urlInput.getText().length());
                }
            } catch (IllegalArgumentException e) {
                showSetup(e.getMessage(), false);
                urlInput.setText(DEFAULT_SERVER);
                urlInput.setSelection(urlInput.getText().length());
            }
        } else {
            showSetup(null, false);
            urlInput.setText(DEFAULT_SERVER);
            urlInput.setSelection(urlInput.getText().length());
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (webView != null) {
            webView.onPause();
            CookieManager.getInstance().flush();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
        }
    }

    @Override
    protected void onDestroy() {
        if (pendingFileCallback != null) {
            pendingFileCallback.onReceiveValue(null);
            pendingFileCallback = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webVisible && webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        if (!webVisible && !currentServer.isEmpty() && !pageLoadFailed) {
            showWeb();
            return;
        }
        super.onBackPressed();
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private GradientDrawable roundedBackground(int color, int radiusDp) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(dp(radiusDp));
        return drawable;
    }

    private GradientDrawable outlinedBackground(int color, int radiusDp, int strokeColor) {
        GradientDrawable drawable = roundedBackground(color, radiusDp);
        drawable.setStroke(dp(1), strokeColor);
        return drawable;
    }

    private Button makeButton(String text, int background, int textColor, boolean bold) {
        Button button = new Button(this);
        button.setText(text);
        button.setAllCaps(false);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        button.setTextColor(textColor);
        button.setTypeface(Typeface.DEFAULT, bold ? Typeface.BOLD : Typeface.NORMAL);
        button.setBackground(roundedBackground(background, 10));
        button.setPadding(dp(16), 0, dp(16), 0);
        button.setMinHeight(0);
        button.setMinimumHeight(0);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setStateListAnimator(null);
        return button;
    }

    private void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(COLOR_BG);

        // Небольшая нативная панель: обновление страницы и смена адреса сервера.
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setBackgroundColor(COLOR_PANEL);
        topBar.setPadding(dp(14), dp(5), dp(8), dp(5));

        TextView brand = new TextView(this);
        brand.setText("VOY");
        brand.setTextColor(COLOR_TEXT);
        brand.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        brand.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        LinearLayout.LayoutParams brandParams = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        topBar.addView(brand, brandParams);

        Button refreshButton = makeButton("Обновить", 0xFF2F3440, COLOR_TEXT, false);
        refreshButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        refreshButton.setPadding(dp(12), 0, dp(12), 0);
        LinearLayout.LayoutParams refreshParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(38));
        refreshParams.leftMargin = dp(6);
        topBar.addView(refreshButton, refreshParams);

        Button serverButton = makeButton("Сервер", COLOR_PRIMARY, Color.WHITE, true);
        serverButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        serverButton.setPadding(dp(12), 0, dp(12), 0);
        LinearLayout.LayoutParams serverParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(38));
        serverParams.leftMargin = dp(6);
        topBar.addView(serverButton, serverParams);

        root.addView(topBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        content = new FrameLayout(this);
        LinearLayout.LayoutParams contentParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        root.addView(content, contentParams);

        webView = new WebView(this);
        webView.setBackgroundColor(COLOR_BG);
        webView.setVisibility(View.GONE);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        content.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        configureWebView();

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setIndeterminate(true);
        progressBar.setProgressTintList(ColorStateList.valueOf(COLOR_PRIMARY));
        progressBar.setVisibility(View.GONE);
        FrameLayout.LayoutParams progressParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(3), Gravity.TOP);
        content.addView(progressBar, progressParams);

        setupView = buildSetupView();
        content.addView(setupView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);

        serverButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showSetup(null, !currentServer.isEmpty() && !pageLoadFailed);
                urlInput.requestFocus();
                urlInput.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        if (setupView.getVisibility() == View.VISIBLE && urlInput.hasFocus()) {
                            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                            if (imm != null) imm.showSoftInput(urlInput, InputMethodManager.SHOW_IMPLICIT);
                        }
                    }
                }, 150);
            }
        });

        refreshButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (currentServer.isEmpty()) return;
                pageLoadFailed = false;
                showWeb();
                if (webView.getUrl() != null && webView.getUrl().startsWith("http")) {
                    webView.reload();
                } else {
                    webView.loadUrl(currentServer);
                }
            }
        });
    }

    private LinearLayout buildSetupView() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(COLOR_BG);
        setupScroll = scroll;

        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setGravity(Gravity.CENTER_HORIZONTAL);
        page.setPadding(dp(22), dp(34), dp(22), dp(28));

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher);
        logo.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
        LinearLayout.LayoutParams logoParams = new LinearLayout.LayoutParams(dp(92), dp(92));
        page.addView(logo, logoParams);

        TextView title = new TextView(this);
        title.setText("VOY");
        title.setTextColor(COLOR_TEXT);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        titleParams.topMargin = dp(10);
        page.addView(title, titleParams);

        TextView subtitle = new TextView(this);
        subtitle.setText("Мессенджер для неографий");
        subtitle.setTextColor(COLOR_MUTED);
        subtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        subtitle.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subtitleParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subtitleParams.topMargin = dp(2);
        page.addView(subtitle, subtitleParams);

        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackground(roundedBackground(COLOR_PANEL_2, 16));
        panel.setPadding(dp(18), dp(18), dp(18), dp(18));
        LinearLayout.LayoutParams panelParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        panelParams.topMargin = dp(24);
        page.addView(panel, panelParams);

        TextView heading = new TextView(this);
        heading.setText("Подключение к серверу");
        heading.setTextColor(COLOR_TEXT);
        heading.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        panel.addView(heading);

        TextView instructions = new TextView(this);
        instructions.setText("Запустите сервер VOY на компьютере и введите его адрес, например http://192.168.1.10:3000\n\nТелефон и компьютер должны быть в одной сети Wi‑Fi.");
        instructions.setTextColor(0xFFB6BDC8);
        instructions.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        instructions.setLineSpacing(0f, 1.2f);
        LinearLayout.LayoutParams instrParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        instrParams.topMargin = dp(10);
        panel.addView(instructions, instrParams);

        urlInput = new EditText(this);
        urlInput.setHint("http://192.168.1.10:3000");
        urlInput.setHintTextColor(COLOR_MUTED);
        urlInput.setTextColor(COLOR_TEXT);
        urlInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        urlInput.setSingleLine(true);
        urlInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        urlInput.setImeOptions(EditorInfo.IME_ACTION_GO);
        urlInput.setBackground(outlinedBackground(COLOR_PANEL, 10, COLOR_BORDER));
        urlInput.setPadding(dp(13), dp(12), dp(13), dp(12));
        LinearLayout.LayoutParams inputParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        inputParams.topMargin = dp(14);
        panel.addView(urlInput, inputParams);

        setupError = new TextView(this);
        setupError.setTextColor(COLOR_DANGER);
        setupError.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        setupError.setVisibility(View.GONE);
        LinearLayout.LayoutParams errorParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        errorParams.topMargin = dp(8);
        panel.addView(setupError, errorParams);

        Button connectButton = makeButton("Подключиться", COLOR_PRIMARY, Color.WHITE, true);
        connectButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        LinearLayout.LayoutParams connectParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(48));
        connectParams.topMargin = dp(14);
        panel.addView(connectButton, connectParams);

        cancelButton = makeButton("Назад", 0xFF343A46, COLOR_TEXT, false);
        cancelButton.setVisibility(View.GONE);
        LinearLayout.LayoutParams cancelParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(44));
        cancelParams.topMargin = dp(8);
        panel.addView(cancelButton, cancelParams);

        TextView footer = new TextView(this);
        footer.setText("VOY");
        footer.setTextColor(COLOR_MUTED);
        footer.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        footer.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams footerParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        footerParams.topMargin = dp(18);
        page.addView(footer, footerParams);

        scroll.addView(page, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        connectButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                connectFromInput();
            }
        });
        cancelButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                hideKeyboard();
                showWeb();
            }
        });
        urlInput.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int actionId, KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                    connectFromInput();
                    return true;
                }
                return false;
            }
        });

        // ScrollView — это View, но переменная setupView должна иметь тип LinearLayout.
        // Оборачиваем прокручиваемую страницу в контейнер без отступов.
        LinearLayout wrapper = new LinearLayout(this);
        wrapper.setOrientation(LinearLayout.VERTICAL);
        wrapper.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        return wrapper;
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadsImagesAutomatically(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setSupportMultipleWindows(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, true);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUrl(request.getUrl());
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUrl(Uri.parse(url));
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                pageLoadFailed = false;
                progressBar.setVisibility(View.VISIBLE);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                progressBar.setVisibility(View.GONE);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    pageLoadFailed = true;
                    progressBar.setVisibility(View.GONE);
                    String description = error.getDescription() != null
                            ? String.valueOf(error.getDescription()) : "сетевая ошибка";
                    showSetup("Не удалось открыть сервер. " + description
                            + "\nПроверьте адрес, Wi‑Fi и что сервер запущен командой npm start.", false);
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> filePathCallback,
                                             FileChooserParams fileChooserParams) {
                if (pendingFileCallback != null) {
                    pendingFileCallback.onReceiveValue(null);
                }
                pendingFileCallback = filePathCallback;

                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(intent, "Выберите файл"), FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception e) {
                    pendingFileCallback = null;
                    filePathCallback.onReceiveValue(null);
                    Toast.makeText(MainActivity.this, "Не удалось открыть выбор файла", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }
        });

        // Ссылки на скачивание открываем во внешнем браузере.
        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimetype, long contentLength) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Не удалось открыть ссылку", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    private boolean handleUrl(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if (scheme == null) return false;
        scheme = scheme.toLowerCase(Locale.ROOT);
        if (scheme.equals("http") || scheme.equals("https")) {
            if (!ServerPolicy.isAllowed(uri.toString())) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception e) {
                    Toast.makeText(this, "Не удалось открыть ссылку", Toast.LENGTH_SHORT).show();
                }
                return true;
            }
            return false;
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (Exception e) {
            Toast.makeText(this, "Не удалось открыть ссылку", Toast.LENGTH_SHORT).show();
        }
        return true;
    }

    @SuppressWarnings("deprecation")
    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_CHOOSER_REQUEST) return;

        Uri[] results = null;
        if (resultCode == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                List<Uri> uris = new ArrayList<>();
                for (int i = 0; i < data.getClipData().getItemCount(); i++) {
                    uris.add(data.getClipData().getItemAt(i).getUri());
                }
                results = uris.toArray(new Uri[0]);
            } else if (data.getData() != null) {
                results = new Uri[]{data.getData()};
            }
        }
        if (pendingFileCallback != null) {
            pendingFileCallback.onReceiveValue(results);
            pendingFileCallback = null;
        }
    }

    private void connectFromInput() {
        String raw = urlInput.getText() != null ? urlInput.getText().toString().trim() : "";
        String server;
        try {
            server = normalizeServerUrl(raw);
        } catch (IllegalArgumentException e) {
            setupError.setText(e.getMessage());
            setupError.setVisibility(View.VISIBLE);
            return;
        }
        if (!ServerPolicy.isAllowed(server)) {
            setupError.setText("Этот сервер не входит в белый список. Официальный сервер: " + ServerPolicy.OFFICIAL_SERVER);
            setupError.setVisibility(View.VISIBLE);
            return;
        }
        setupError.setVisibility(View.GONE);
        currentServer = server;
        prefs.edit().putString(KEY_SERVER, currentServer).apply();
        hideKeyboard();
        loadServer(currentServer);
    }

    private String normalizeServerUrl(String raw) {
        if (raw == null || raw.trim().isEmpty()) {
            throw new IllegalArgumentException("Введите адрес сервера.");
        }
        String value = raw.trim();
        if (value.matches(".*\\s+.*")) {
            throw new IllegalArgumentException("Адрес сервера не должен содержать пробелы.");
        }
        if (!value.matches("(?i)^[a-z][a-z0-9+.-]*://.*")) {
            value = "http://" + value;
        }
        Uri uri = Uri.parse(value);
        String scheme = uri.getScheme();
        if (scheme == null) {
            throw new IllegalArgumentException("Неверный адрес. Пример: http://192.168.1.10:3000");
        }
        scheme = scheme.toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) {
            throw new IllegalArgumentException("Поддерживаются только адреса http:// или https://.");
        }
        String host = uri.getHost();
        if (host == null || host.trim().isEmpty()) {
            throw new IllegalArgumentException("Неверный адрес. Пример: http://192.168.1.10:3000");
        }
        if (uri.getPath() == null || uri.getPath().isEmpty()) {
            value = value + "/";
        }
        return value;
    }

    private void loadServer(String server) {
        if (!ServerPolicy.isAllowed(server)) {
            showSetup("Этот сервер не входит в белый список. Официальный сервер: " + ServerPolicy.OFFICIAL_SERVER, false);
            urlInput.setText(DEFAULT_SERVER);
            urlInput.setSelection(urlInput.getText().length());
            return;
        }
        pageLoadFailed = false;
        showWeb();
        webView.loadUrl(server);
    }

    private void showWeb() {
        webVisible = true;
        setupView.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
    }

    private void showSetup(String error, boolean allowCancel) {
        webVisible = false;
        if (webView != null) {
            webView.setVisibility(View.GONE);
        }
        progressBar.setVisibility(View.GONE);
        setupView.setVisibility(View.VISIBLE);
        urlInput.setText(currentServer);
        urlInput.setSelection(urlInput.getText().length());
        cancelButton.setVisibility(allowCancel ? View.VISIBLE : View.GONE);
        if (error == null || error.isEmpty()) {
            setupError.setVisibility(View.GONE);
        } else {
            setupError.setText(error);
            setupError.setVisibility(View.VISIBLE);
        }
        setupScroll.post(new Runnable() {
            @Override
            public void run() {
                setupScroll.scrollTo(0, 0);
            }
        });
    }

    private void hideKeyboard() {
        View focus = getCurrentFocus();
        if (focus != null) {
            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(focus.getWindowToken(), 0);
            focus.clearFocus();
        }
    }
}
