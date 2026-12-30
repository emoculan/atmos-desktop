# Atmos Upstream Watch

[İmzalı fork kanalı](ATMOS_FILES_RELEASE.md) seçiliyse (`atmos-files/fork-channel`)
izleyici yalnız yayımlanmış Atmos Files paketini ve yayın iş akışının durumunu
kontrol eder. **Masaüstüne yalnız yeni imzalı paket doğrulanıp etkinleştirildiğinde
bir bildirim gelir.** `atmos-files update --notify` bu bildirimi normal öncelikle
ve 5 saniye süreyle gönderir. Aynı sürümün tekrar kurulması sessizdir.

Fork kanalında yerel Git taraması, `origin/desktop` dalına otomatik push,
çatışma tahmini ve PR takibi yapılmaz. GitHub Actions, `atmos-files` için
upstream'i doğrudan okur. `desktop` dalında başarılı bir `Tests` çalışması,
`atmos-files` ile birleştirme denemesi veya paket yayını değildir.

## Sürüm kontrolü

İzleyici seçili kanalın `index.json` imzasını, kararlı sürümünü ve fork kanalında
paket kimliğini doğrular. İlk turdaki sürüm başlangıç değeri olarak kaydedilir.
Sonraki turlarda izleyici `atmos-files-update.service` birimini yalnız daha yeni,
henüz kurulmamış bir sürüm için başlatır. Tetikleme başarısız olursa sonraki
turda yeniden denenir. Fork kanalında hatalar masaüstü bildirimi üretmez;
`atmos-upstream-watch status`, `watch.log` ve güncelleyicinin `update.log`
dosyası tanılama için kullanılabilir.

Fork kanalında izleyici her turda son zamanlanmış çalışmayı ve son tamamlanan
çalışmayı kontrol eder. **İki saat** boyunca zamanlanmış çalışma başlamazsa
veya zamanlanmış çalışmalardan hiçbiri tamamlanmazsa özete uyarı yazar. Eşik saniye cinsinden
`ATMOS_WATCH_WORKFLOW_MAX_AGE_SEC` ile ayarlanabilir. Elle çalıştırma
zamanlayıcının gecikmesini gizlemez. Başarısız sonuç ve botun açık durdurma
kaydı için süre beklenmez. Özette ilgili GitHub bağlantısı bulunur.
Botun durdurma kaydı kapatıldığında, kayıtta bağlantısı verilen ve kapanıştan
önce tamamlanmış başarısız çalışma güncel hata sayılmaz. Aynı çalışmanın yeni
denemesi, başka bir hata ve zamanlayıcının gecikmesi ayrıca değerlendirilir.
Bilgisayar kapalıyken kontrol yapılamaz; izleyici açılıştan sonraki turda
güncel durumu kontrol eder. Bu kontrol GitHub'da iş başlatmaz.

## Yalnız upstream kanalında kaynak izleme

Bu bölüm `fork-channel` işareti olmayan kurulumlar içindir. Bu kanaldaki
uyarılar da normal öncelikle ve 5 saniye süreyle gönderilir.

- **Bağımsız bare önbellek:** `~/.local/share/atmos-upstream-watch/repo.git`
  yalnız `origin/desktop`, seçilen geliştirme dalı (`origin/atmos-files` veya
  fallback `origin/feat/atmos-files`) ve `upstream/desktop` ref'lerini tutar.
  Push yalnız `refs/heads/desktop` hedeflenir; başka dal, tag veya checkout
  değiştirilmez. Force push kullanılmaz.
- **Geliştirme dalı seçimi:** Her turda `origin` üzerinde önce
  `refs/heads/atmos-files` aranır (`git ls-remote --exit-code`); varsa
  `origin/atmos-files` öncelikli olarak kullanılır. Yoksa `origin/feat/atmos-files`
  fallback'i kullanılır. Yeni uzak dal sonradan oluştuğunda izleyici bir
  sonraki turda otomatik olarak yeni dala geçer ve bunu özete kaydeder; eski
  dal silinmez/değiştirilmez. Özet, seçilen dalı `(öncelikli)` veya
  `(fallback; origin/atmos-files henüz yok)` etiketiyle ve tercih sırasını
  gösterir. `ATMOS_WATCH_DEV_BRANCHES` ile virgülle sıralı özel aday listesi
  verilebilir (`ATMOS_WATCH_DEV_BRANCH` tek dal için eski uyumluluk seçeneğidir).
- **Fast-forward sync:** `origin/desktop` upstream'in atasıysa push edilir,
  ardından `git ls-remote` ile uzak SHA doğrulanır. Origin ilerideyse veya
  geçmiş ayrışmışsa hiçbir şey yazılmaz; durum özette ve tek seferlik
  bildirimde gösterilir.
- **Çatışma kontrolü:** Seçilen geliştirme dalı ile upstream `desktop`
  arasında `merge-tree` yalnız bare önbellekte çalışır; çalışma ağacına dosya
  yazmaz. Aynı çatışma dosya kümesi yeni upstream commit'lerinde tekrar
  bildirilmez. Çatışma çözümü veya merge otomatik yapılmaz.
- **PR takibi:** PR listesi her turda sorgulanır; yorum/review ayrıntıları
  yalnız PR değiştiğinde (veya 24 saatte bir tam yenilemede) çekilir. Açık
  PR'ların CI durumu (commit status + check-runs) ise PR meta verisi
  değişmese bile her turda sorgulanır; böylece yeni bir check-run veya durum
  değişimi aynı turda yakalanır. `gh api --paginate --slurp` yanıtındaki
  `[{total_count, check_runs:[...]}]` sayfaları düzleştirilerek tüm check-run
  sayfaları hesaba katılır. Yeni yorum/review kimlikleri, PR durumu, taslak,
  merge, hedef dal, yeni commit ve CI durumu özete ayrı olaylar olarak yazılır.

## Ortak çalışma biçimi

- **Kilit ve tekrar engelleme:** Kilit dizini eşzamanlı turları engeller.
  Geçerli pid'i canlı olan kilit, süre ne olursa olsun kırılmaz. Pid dosyası
  henüz yazılmamış (mkdir → pid yazma aralığı) taze kilitler bekleme olarak
  kabul edilir ve atlanır; yalnız ölü pid veya 60 saniyeden eski eksik/geçersiz
  pid'li kilit, kısa süreli bir kurtarma mutex'i altında temizlenir. Yalnız upstream kanalında hata
  bildirimleri aynı hata için 6 saat (yapılandırılabilir) susturulur. Hata
  düzelince sayaç sıfırlanır.
- **Kalıcı özet:** `summary.md` her turda atomik yazılır. Fork kanalında sürüm,
  güncelleme servisi, yayın iş akışı ve hatalar gösterilir. Upstream kanalında
  commit, ayna, çatışma ve PR bilgileri de yer alır.

## Kurulu dosyalar

| Yol | Kaynak |
|---|---|
| `~/.local/bin/atmos-upstream-watch` | `linux/atmos-files-standalone/upstream-watch/atmos-upstream-watch` |
| `~/.local/lib/atmos-upstream-watch/` | Upstream imzası için `verify-release.cjs` ve `trusted-keys.json`; fork kanalı kurulu güncelleyicinin doğrulayıcısını ve `fork-keys.json` dosyasını kullanır |
| `~/.config/systemd/user/atmos-upstream-watch.service` | `templates/atmos-upstream-watch.service.in` |
| `~/.config/systemd/user/atmos-upstream-watch.timer` | `templates/atmos-upstream-watch.timer` |
| `~/.local/share/atmos-upstream-watch/summary.md` | kalıcı okunabilir özet |
| `~/.local/share/atmos-upstream-watch/watch.log` | zaman damgalı log (1 MB'ta döner) |
| `~/.local/share/atmos-upstream-watch/state.json` | son görülen kimlikler/commit'ler/sürüm |
| `~/.local/share/atmos-upstream-watch/repo.git` | yalnız upstream için bare önbellek |

`install.sh` yalnız dosyaları kopyalar; systemd etkinleştirme ve ilk baseline
ayrı adımlardır. Timer 15 dakikada bir (`*:0/15`, 2 dakikaya kadar rastgele
gecikme) çalışır; `Persistent=true` kaçırılan turu telafi eder.

## Bildirim sıklığı, komut ve fast-forward

- **Güncelleme bildirimi:** Fork kanalında izleyici yayımlanan son paketin
  `releases/latest/download/index.json` dosyasını kontrol eder. Sürüm tespiti ve servisin
  başlatılması sessizdir. `atmos-files update --notify` yeni imzalı paketi doğrulayıp
  etkinleştirdikten sonra bir kez bildirir. Files içeriği aynı kalsa da yeni
  sürüm bildirilir. Aynı sürümün tekrar kontrolü ve zorla kurulumu sessizdir.
- **Yalnız upstream kanalındaki uyarılar:** İzleyici engellenen senkronizasyonu, çatışma dosyalarının
  değişmesini, çatışmanın çözülmesini ve hataları bildirir. Aynı hata 6 saat
  boyunca tekrar bildirilmez (`ATMOS_WATCH_ERROR_COOLDOWN_SEC`).
- **Her iki kanalda** `atmos-files-update.service` izleyici tarafından sürüm başına yalnız
  bir kez başlatılır; başarısız başlatma sonraki turda yeniden denenir.
  Sıklığı değiştirmek için timer'ın `OnCalendar` satırını düzenleyip
  `systemctl --user daemon-reload` çalıştırın.
- **Komut:** Zamanlayıcı `~/.local/bin/atmos-upstream-watch run` komutunu
  çağırır. Elle aynı tur `atmos-upstream-watch run`, kalıcı özeti okumak
  `atmos-upstream-watch status` ile yapılır. Servis durumu:
  `systemctl --user status atmos-upstream-watch.timer` ve
  `systemctl --user show atmos-upstream-watch.service -p Result`.
- **Upstream kanalında fast-forward:** İlk kurulumda `origin/desktop` zaten upstream ile
  aynı commit'te olduğu için push gerekmedi; `in-sync` doğrulandı. Sonraki bir
  turda upstream `9b01793` → `ca41a73` ilerleyince izleyici gerçek
  `origin/desktop` dalını fast-forward push ile güncelledi; `git ls-remote`
  doğrulaması ve `state.sync.verified=true` ile `ca41a73` eşleşmesi doğrulandı.
  Başka dal/checkout değişmedi. Fast-forward ve non-fast-forward reddi ayrıca
  yerel bare remote ile kontrollü testte gerçek `git push` üzerinden
  doğrulanır. Non-fast-forward durumunda push reddedilir/dokunulmaz ve bir kez
  bildirilir.

## Kurulum ve etkinleştirme

```sh
linux/atmos-files-standalone/upstream-watch/install.sh
systemctl --user daemon-reload
systemctl --user enable --now atmos-upstream-watch.timer
atmos-upstream-watch run    # ilk kontrol; güncelleme servisini tetiklemez
atmos-upstream-watch status # kalıcı özeti yazdırır
```

Servis dosyası `NoNewPrivileges`, `PrivateTmp`, `ProtectSystem=strict`,
`ProtectControlGroups`, `RestrictSUIDSGID`, `RestrictRealtime`,
`LockPersonality`, `RestrictAddressFamilies`, `UMask=0077` ve yalnız veri
dizini ile gh yapılandırma/önbelleğini kapsayan `ReadWritePaths` kullanır.
Node JIT'i engellenmemesi için `MemoryDenyWriteExecute` bilinçli olarak yoktur.

`gh` kimlik doğrulaması mevcut oturumdaki gh/keyring yapılandırmasını kullanır;
token veya parola bu araç tarafından dosyaya yazılmaz. Loglarda token benzeri
değerler `[redacted]` ile maskelenir. Kalıcı özet, `$HOME` altındaki yolları
`$HOME/...` biçiminde gösterir. Eksik pid kurtarma eşiği
`ATMOS_WATCH_LOCK_GRACE_MS` ile değiştirilebilir (varsayılan 60000 ms).

## Test

```sh
node --test linux/tests/atmos-upstream-watch.test.cjs linux/tests/atmos-files-standalone.test.cjs
```

Testler gerçek uzaklara veya systemd'ye dokunmaz: geçici dizinde yerel bare
origin/upstream depoları, sahte `gh`, `curl`, `notify-send` ve `systemctl`
komutları kullanır. Fast-forward sync, non-fast-forward reddi, yanlış depo
reddi, `origin/atmos-files` önceliği ve `origin/feat/atmos-files` fallback'i,
yeni dal oluşunca otomatik geçiş, baseline'da tetiklememe, sonraki sürümde
tetikleme, PR yorum/review/merge/CI olayları, PR meta verisi değişmeden açık
PR CI değişimi, sayfalı slurp check-run düzleştirme, kilit yarışı/canlı eski
kilit/ölü kilit davranışı, çatışma tespiti, tekrar bastırma, hata tekrarı ve
kurulum/kaldırma akışı kontrol edilir.

## Geri alma

```sh
# Timer'ı durdur, kurulu script/unit dosyalarını kaldır; veri/log/önbellek kalsın:
linux/atmos-files-standalone/upstream-watch/install.sh --uninstall

# Yukarıdakine ek olarak veri/log/önbelleği de kaldır:
linux/atmos-files-standalone/upstream-watch/install.sh --purge
```

Geri alma elle de yapılabilir:

```sh
systemctl --user disable --now atmos-upstream-watch.timer
rm -f ~/.config/systemd/user/atmos-upstream-watch.{service,timer} \
      ~/.local/bin/atmos-upstream-watch
systemctl --user daemon-reload
```

Upstream kanalındaki otomatik origin sync yalnız fast-forward'tir; geri alma gerekirse force push
kullanılmaz, ilgili commit elle revert edilir veya yeni PR açılır. Atmos Files
uygulama sürümü geri alma işlemi bu izleyiciden bağımsızdır
(`atmos-files rollback`).

## Kapsam dışı

- PR merge veya çatışma çözme otomatik yapılmaz.
- `atmos-files-update.service` yalnız yeni sürümde çağrılır; indirme ve SHA-256
  doğrulaması mevcut Atmos Files güncelleyicisinin işidir.
- Başka dal, tag, worktree veya checkout değiştirilmez.
