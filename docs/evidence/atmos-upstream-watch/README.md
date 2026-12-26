# Atmos Upstream Watch — kanıt kaydı

Tarih: 2026-12-26 (yerel saat 21:29–21:40, Europe/Istanbul)
Kapsam: `linux/atmos-files-standalone/upstream-watch/`,
`linux/tests/atmos-upstream-watch.test.cjs`, `docs/ATMOS_UPSTREAM_WATCH.md` ve
`$HOME/.local`, `$HOME/.config/systemd/user` altındaki yerel kurulum.

## Sonuç

- İzleyici kuruldu, systemd user timer'ı etkinleştirildi ve `active`/`enabled`.
- İlk baseline çalıştırıldı: upstream desktop `9b01793`, `desktop-latest`
  sürümü `2.0.26`, 7 PR snapshot'ı kaydedildi.
- **Gerçek fast-forward sync doğrulandı:** 21:39:58 systemd servis turunda
  upstream `9b01793` → `ca41a73` ilerledi; izleyici `origin/desktop` dalını
  fast-forward push ile `ca41a73`'e güncelledi ve `git ls-remote` ile doğruladı
  (`state.sync.status=synced`, `verified=true`). `origin/desktop` ve
  `upstream/desktop` artık `ca41a73`; `origin/feat/atmos-files` `ed3d1e2`
  olarak dokunulmadan kaldı; `origin/atmos-files` henüz yok.
- Baseline sırasında ve sonraki turlarda `atmos-files-update.service` izleyici
  tarafından **tetiklenmedi**: `state.release.triggerState=baseline`,
  `triggeredVersion=2.0.26` ve logda tetikleme kaydı yok. Servisin son
  çalışması `21:32:18` (paralel launcher doğrulaması) olarak kaldı; izleyici
  servis turu `21:39:58` idi.
- **Geliştirme dalı seçimi:** Tercih sırası `origin/atmos-files` →
  `origin/feat/atmos-files`. Şu an yeni uzak dal yok; kurulu özet doğru
  fallback'i (`origin/feat/atmos-files @ ed3d1e2`, `fallback; origin/atmos-files
  henüz yok`) gösteriyor. Kontrollü testte yeni uzak dal oluşturulduğunda bir
  sonraki turda `origin/atmos-files`'ın öncelikli seçildiği, eski dalın
  değiştirilmediği ve geçişin bir kez bildirildiği doğrulandı.
- **Çatışma:** `origin/feat/atmos-files @ ed3d1e2` (fallback) ile upstream
  desktop `ca41a73` arasında `git merge-tree --write-tree --name-only` ile
  bare önbellekte 6 çakışan dosya bulundu ve özete yazıldı. Otomatik merge
  yapılmadı.
- **İnceleme düzeltmeleri uygulandı ve kurulu izleyiciye yansıtıldı:**
  - `gh api --paginate --slurp` check-runs yanıtındaki
    `[{total_count, check_runs:[...]}]` sayfaları düzleştiriliyor; tüm
    sayfalar CI hesabına katılıyor.
  - PR meta verisi değişmese bile açık PR'ların CI durumu her turda sorgulanıp
    değişim aynı turda bildiriliyor; kapalı PR'lar için ayrıntı çekimi eski
    koşullarla sınırlı.
  - Kilit: canlı pid'li kilit süresi ne olursa olsun kırılmıyor; pid dosyası
    henüz yazılmamış taze kilit yarışı bekleme olarak atlanıyor; ölü pid veya
    60 saniyeden eski eksik/geçersiz pid'li kilit kurtarma mutex'i altında
    temizleniyor.
  - Kanıt dosyalarındaki kişisel kullanıcı/home yolları `$HOME` ile
    değiştirildi; kalıcı özet de yolları `$HOME/...` biçiminde yazıyor.
- `systemd-analyze --user verify` çıkış 0; `systemd-analyze --user security`
  sonucu `3.4 OK`. Servis systemd sandbox'ı altında `Result=success`,
  `ExecMainStatus=0` ile çalıştı.
- Kontrollü testler: 9/9 geçti (`node --test linux/tests/atmos-upstream-watch.test.cjs`).
- Git stage/commit/push (izleyicinin kendi `origin/desktop` fast-forward sync'i
  dışında) yapılmadı; gizli bilgi kaydedilmedi.

## Bildirim sıklığı, komut ve fast-forward

- **Bildirim sıklığı:** Timer 15 dakikada bir (`*:0/15`, 2 dakikaya kadar
  rastgele gecikme) çalışır. Bildirim yalnız yeni olay/çatışma/hata olduğunda
  gider; baseline ve değişiklik olmayan turlar sessizdir. Olaylar tek özet
  bildiriminde toplanır, aynı hata 6 saat tekrar bildirilmez, aynı çatışma
  dosya kümesi ve aynı PR olayı tekrar bildirilmez. Güncelleme servisi sürüm
  başına bir kez başlatılır; başarısız başlatma sonraki turda yeniden denenir.
- **Komut:** Timer `$HOME/.local/bin/atmos-upstream-watch run` çalıştırır. Elle
  `atmos-upstream-watch run` ve özet için `atmos-upstream-watch status`
  kullanılır; servis `$HOME/.config/systemd/user/atmos-upstream-watch.service`,
  zamanlayıcı `atmos-upstream-watch.timer` adıyladır.
- **Gerçek fast-forward:** İlk sync'te uçlar aynıydı; sonraki systemd turunda
  gerçek `origin/desktop` push'u `9b01793 -> ca41a73` olarak çalıştı ve
  doğrulandı. Non-fast-forward reddi kontrollü testte doğrulandı; gerçek
  uzakta origin ilerideyse/ayrışmışsa yazılmaz ve bir kez bildirilir.

## Çalıştırılan komutlar ve sonuçlar

| Komut | Sonuç | Kanıt |
|---|---|---|
| `linux/atmos-files-standalone/upstream-watch/install.sh` | 0 | [install.txt](install.txt) |
| `systemctl --user daemon-reload` | 0 | — |
| `~/.local/bin/atmos-upstream-watch run` (ilk baseline) | 0 | [watch-log.txt](watch-log.txt), [summary.md](summary.md) |
| `systemctl --user enable --now atmos-upstream-watch.timer` | 0 | [enable.txt](enable.txt), [timer-status.txt](timer-status.txt) |
| `systemctl --user start atmos-upstream-watch.service` | 0, `Result=success` | [watcher-service-state.txt](watcher-service-state.txt), [watch-log.txt](watch-log.txt) |
| `systemd-analyze --user verify ...` | 0 | [systemd-verify.txt](systemd-verify.txt) |
| `systemd-analyze --user security atmos-upstream-watch.service` | 0, `3.4 OK` | [systemd-security.txt](systemd-security.txt) |
| `node --test linux/tests/atmos-upstream-watch.test.cjs` | 0, 9/9 | [tests.txt](tests.txt), [branch-selection.txt](branch-selection.txt) |
| `git ls-remote ...` / `gh api ... --jq .permissions` | eşit (`ca41a73`) / `push: true` | [remote-heads.txt](remote-heads.txt), [fast-forward-check.txt](fast-forward-check.txt) |

## Çatışan dosyalar (fallback dal ile bildirildi, merge edilmedi)

- `core/system/files/cleanup.js`
- `core/system/files/files-app.js`
- `core/system/files/files-panel.js`
- `core/system/files/host/files-open.test.cjs`
- `core/system/files/preview.js`
- `core/system/files/viewer.js`

`origin/atmos-files` oluşturulduğunda izleyici bir sonraki turda bu dalı
öncelikli seçecek; çatışma sonucu yeni dalın commit'ine göre yeniden
hesaplanacak ve özet güncellenecektir.

## Kanıt dosyaları

- [summary.md](summary.md): kurulu kalıcı özetin kopyası (gerçek FF sync,
  fallback seçimi ve `$HOME` yolları dahil).
- [watch-log.txt](watch-log.txt): baseline, önceki turlar ve gerçek FF sync
  servis turu logu.
- [tests.txt](tests.txt): kontrollü test çıktısı (9/9; CI sayfalama/CI
  değişimi ve kilit regresyonları dahil).
- [branch-selection.txt](branch-selection.txt): uzak dal yokluğu, kurulu
  özet/state seçimi ve öncelik/fallback test sonucu.
- [fast-forward-check.txt](fast-forward-check.txt): salt okunur push izni,
  credential helper, gerçek FF sync sonucu ve uzak uç doğrulaması.
- [install.txt](install.txt), [enable.txt](enable.txt): kurulum ve timer
  etkinleştirme (kişisel yollar `$HOME` olarak gösterilir).
- [timer-status.txt](timer-status.txt), [remote-heads.txt](remote-heads.txt),
  [watcher-service-state.txt](watcher-service-state.txt),
  [update-service-state.txt](update-service-state.txt): son doğrulama çıktıları.
- [systemd-verify.txt](systemd-verify.txt), [systemd-security.txt](systemd-security.txt):
  unit doğrulama ve güvenlik denetimi.

Not: Depodaki `.gitignore` `*.log` dosyalarını dışladığı için kanıt metinleri
`.txt` uzantısıyla saklandı; yerel çalışma logu
`$HOME/.local/share/atmos-upstream-watch/watch.log` altındadır.

## Geri alma

```sh
linux/atmos-files-standalone/upstream-watch/install.sh --uninstall
# veri/log/önbellek da kaldırılsın istenirse:
linux/atmos-files-standalone/upstream-watch/install.sh --purge
```

`--uninstall` timer'ı durdurur, `$HOME/.local/bin/atmos-upstream-watch` ve iki
systemd unit dosyasını kaldırır, `daemon-reload` yapar; veri dizinini korur.
Otomatik origin sync yalnız fast-forward olduğundan geri alma force push ile
değil, gerekirse elle revert/PR ile yapılır.
