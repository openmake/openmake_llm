//! exec 코어 단위 보강 — fixture 로 관찰할 수 없거나 TS 에 없는 상태(호스트 없음·Windows·샌드박스 꺼짐 일괄 승인·훅 자물쇠·
//! PATH 캐시·확인 panic·프로파일 정리·NUL 명령·사라진 cwd·task_end 순서).
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod support;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};

use omk_bridge_core::constants::{EXEC_TIMEOUT_MS, ExecStop, exec_stop_notice};
use omk_bridge_core::core::{BridgeCore, BridgeCoreOptions, TaskEndHook};
use omk_bridge_core::exec::{ConfirmAnswer, ConfirmFn, ExecHost};
use omk_bridge_core::msg::BridgeMsg;
use omk_bridge_core::platform::Platform;
use omk_bridge_core::timed_fs::FsGate;
use serde_json::{Value, json};
use support::{TmpDir, runtime};

fn answer(a: ConfirmAnswer) -> ConfirmFn {
    Box::new(move |_| Box::pin(async move { a }))
}

fn host(tmp: &TmpDir, confirm: ConfirmFn) -> ExecHost {
    std::fs::create_dir_all(tmp.join("home")).unwrap();
    ExecHost {
        confirm,
        env: vec![
            ("PATH".to_owned(), "/usr/bin:/bin".to_owned()),
            ("HOME".to_owned(), tmp.join("home")),
            ("SHELL".to_owned(), "/bin/sh".to_owned()),
        ],
        home: tmp.join("home"),
        platform: Platform::Darwin,
        sandbox_enabled: false,
        sandbox_profile_dir: tmp.join("prof"),
        auto_approve_all: false,
        on_auto_approve_change: None,
        exec_timeout_ms: EXEC_TIMEOUT_MS,
    }
}

fn bare(folder: &str, on_task_end: Option<TaskEndHook>) -> BridgeCore {
    let opts = BridgeCoreOptions {
        folder: folder.to_owned(),
        fs_timeout_ms: 15_000,
        on_task_end,
    };
    BridgeCore::new(opts).unwrap()
}

fn send(c: &BridgeCore, v: Value) -> Value {
    runtime()
        .block_on(c.handle_exec(&BridgeMsg::from_json(&v)))
        .to_json()
}

const REJECTED: &str = "사용자가 명령 실행을 거부했습니다";

/// 호스트 없는 코어 — exec 는 확인 = 거부(126, 차단 목록은 그 앞에서 돈다), worktree 는 git 을 띄우지 않고 거절(D-37·D-38).
#[test]
fn core_without_host() {
    let tmp = TmpDir::new();
    let c = bare(&tmp.path, None);
    assert_eq!(
        send(&c, json!({"kind": "exec", "command": "touch ran"})),
        json!({"ok": false, "error": REJECTED, "exitCode": 126})
    );
    assert!(std::fs::metadata(tmp.join("ran")).is_err());
    let r = send(&c, json!({"kind": "exec", "command": "sudo ls"}));
    assert_eq!(r["error"], "위험 명령으로 차단됨: 권한 상승(sudo)");
    let r = send(
        &c,
        json!({"kind": "worktree", "op": "add", "taskId": "nohost-task"}),
    );
    assert_eq!(
        r,
        json!({"ok": false, "error": "exec 호스트가 설정되지 않았습니다"})
    );
    assert_eq!(c.capabilities().len(), 13);
    c.clear_auto_approve();
    assert_eq!(c.auto_approved_count(), 0);
}

/// Windows 는 'all' 을 이번 명령만 허용으로 낮춘다 — 기억하지 않고 다음에 다시 묻는다.
#[test]
fn windows_all_is_once() {
    let tmp = TmpDir::new();
    let asked = Arc::new(AtomicUsize::new(0));
    let n = Arc::clone(&asked);
    let confirm: ConfirmFn = Box::new(move |_| {
        n.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { ConfirmAnswer::All })
    });
    let mut h = host(&tmp, confirm);
    h.platform = Platform::Win32;
    let c = bare(&tmp.path, None).with_exec_host(h);
    for _ in 0..2 {
        // cmd.exe 가 없는 장비에서는 띄우기 실패(1) — 승인됐다는 것(ok:true)만 본다.
        let r = send(
            &c,
            json!({"kind": "exec", "command": "echo x", "taskId": "task-win"}),
        );
        assert_eq!(r["ok"], true, "{r}");
    }
    assert_eq!(
        (asked.load(Ordering::SeqCst), c.auto_approved_count()),
        (2, 0)
    );
}

/// exec 샌드박스가 꺼진 macOS(OMK_BRIDGE_SANDBOX=0 — Linux 도 같다)도 'all' 을 이번 명령만 허용으로 낮춘다. 실행은 한다.
#[test]
fn sandbox_off_all_is_once() {
    let tmp = TmpDir::new();
    let asked = Arc::new(AtomicUsize::new(0));
    let n = Arc::clone(&asked);
    let confirm: ConfirmFn = Box::new(move |_| {
        n.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { ConfirmAnswer::All })
    });
    let changes = Arc::new(AtomicUsize::new(0));
    let seen = Arc::clone(&changes);
    let mut h = host(&tmp, confirm);
    h.on_auto_approve_change = Some(Box::new(move || {
        seen.fetch_add(1, Ordering::SeqCst);
    }));
    assert!(!h.sandbox_enabled);
    let c = bare(&tmp.path, None).with_exec_host(h);
    for n in 0..2 {
        let r = send(
            &c,
            json!({"kind": "exec", "command": format!("echo -n run-{n}"), "taskId": "task-off"}),
        );
        assert_eq!(
            (r["ok"].clone(), r["stdout"].clone()),
            (json!(true), json!(format!("run-{n}"))),
            "{r}"
        );
    }
    assert_eq!(
        (
            asked.load(Ordering::SeqCst),
            c.auto_approved_count(),
            changes.load(Ordering::SeqCst)
        ),
        (2, 0, 0)
    );
}

/// exec 샌드박스가 켜진 macOS 는 'all' 을 그 작업 동안 기억한다 — 다음 명령은 묻지 않는다. 프로파일을 준비하지 않아 실행은
/// fail-closed 로 거절되지만(자식을 띄우지 않는다) 승인은 그 앞에서 기록된다.
#[test]
fn sandbox_on_all_is_remembered() {
    let tmp = TmpDir::new();
    let asked = Arc::new(AtomicUsize::new(0));
    let n = Arc::clone(&asked);
    let confirm: ConfirmFn = Box::new(move |_| {
        n.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { ConfirmAnswer::All })
    });
    let mut h = host(&tmp, confirm);
    h.sandbox_enabled = true;
    let c = bare(&tmp.path, None).with_exec_host(h);
    for _ in 0..2 {
        let r = send(
            &c,
            json!({"kind": "exec", "command": "touch ran", "taskId": "task-on"}),
        );
        assert_eq!(
            (r["ok"].clone(), r["exitCode"].clone()),
            (json!(false), json!(126)),
            "{r}"
        );
    }
    assert!(std::fs::metadata(tmp.join("ran")).is_err());
    assert_eq!(
        (asked.load(Ordering::SeqCst), c.auto_approved_count()),
        (1, 1)
    );
}

/// 변화 훅은 자물쇠 밖에서 불린다 — 훅 안에서 count·clear 를 불러도 멈추지 않는다.
#[test]
fn hook_runs_outside_lock() {
    let tmp = TmpDir::new();
    let cell: Arc<OnceLock<Weak<BridgeCore>>> = Arc::new(OnceLock::new());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (c2, s2) = (Arc::clone(&cell), Arc::clone(&seen));
    let mut h = host(&tmp, answer(ConfirmAnswer::All));
    // 일괄 승인은 샌드박스가 켜진 호스트에서만 기억한다 — 프로파일이 없어 실행은 fail-closed 로 거절된다(승인은 그 앞에서 기록).
    h.sandbox_enabled = true;
    h.on_auto_approve_change = Some(Box::new(move || {
        if let Some(core) = c2.get().and_then(Weak::upgrade) {
            s2.lock().unwrap().push(core.auto_approved_count());
        }
    }));
    let core = Arc::new(bare(&tmp.path, None).with_exec_host(h));
    let _ = cell.set(Arc::downgrade(&core));
    send(
        &core,
        json!({"kind": "exec", "command": "true", "taskId": "task-hook"}),
    );
    core.clear_auto_approve();
    send(&core, json!({"kind": "task_end", "taskId": "task-none"}));
    assert_eq!(*seen.lock().unwrap(), [1, 0]);
}

/// task_end — 호스트 정리 훅이 먼저(그때는 아직 승인 중), 그다음 회수.
#[test]
fn task_end_calls_host_hook_before_revoking() {
    let tmp = TmpDir::new();
    let cell: Arc<OnceLock<Weak<BridgeCore>>> = Arc::new(OnceLock::new());
    let at_hook = Arc::new(Mutex::new(Vec::new()));
    let (c2, s2) = (Arc::clone(&cell), Arc::clone(&at_hook));
    let hook: TaskEndHook = Box::new(move |t| {
        let n = c2
            .get()
            .and_then(Weak::upgrade)
            .map(|c| c.auto_approved_count());
        s2.lock().unwrap().push((t.map(str::to_owned), n));
    });
    // 일괄 승인은 샌드박스가 켜진 호스트에서만 기억한다 — 프로파일이 없어 실행은 fail-closed 로 거절된다(승인은 그 앞에서 기록).
    let mut h = host(&tmp, answer(ConfirmAnswer::All));
    h.sandbox_enabled = true;
    let core = Arc::new(bare(&tmp.path, Some(hook)).with_exec_host(h));
    let _ = cell.set(Arc::downgrade(&core));
    send(
        &core,
        json!({"kind": "exec", "command": "true", "taskId": "task-end-1"}),
    );
    send(&core, json!({"kind": "task_end", "taskId": "task-end-1"}));
    assert_eq!(
        *at_hook.lock().unwrap(),
        [(Some("task-end-1".to_owned()), Some(1))]
    );
    assert_eq!(core.auto_approved_count(), 0);
}

/// 확인 future 가 panic 하거나 확인 함수 자체가 panic 하면 거부.
#[test]
fn confirm_panic_is_refusal() {
    let tmp = TmpDir::new();
    let in_future: ConfirmFn = Box::new(|_| Box::pin(async { panic!("확인 창이 죽었다") }));
    let sync: ConfirmFn = Box::new(|_| panic!("확인 함수가 죽었다"));
    for confirm in [in_future, sync] {
        let c = bare(&tmp.path, None).with_exec_host(host(&tmp, confirm));
        let r = send(&c, json!({"kind": "exec", "command": "touch ran"}));
        assert_eq!(r, json!({"ok": false, "error": REJECTED, "exitCode": 126}));
        assert!(std::fs::metadata(tmp.join("ran")).is_err());
    }
}

/// PATH 캐시 — 동시에 온 exec 2개에 로그인 셸 탐지는 1번, prepare 뒤에는 다시 계산.
#[test]
fn path_cache_probes_once_and_resets_on_prepare() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = TmpDir::new();
    let shell = tmp.join("loginshell");
    let count = tmp.join("probes");
    std::fs::write(
        &shell,
        format!("#!/bin/sh\necho x >> '{count}'\nsleep 0.2\nprintf /usr/bin:/bin\n"),
    )
    .unwrap();
    std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut h = host(&tmp, answer(ConfirmAnswer::Yes));
    h.env.retain(|(k, _)| k != "SHELL");
    h.env.push(("SHELL".to_owned(), shell));
    let core = Arc::new(bare(&tmp.path, None).with_exec_host(h));
    let probes = || {
        std::fs::read_to_string(&count)
            .unwrap_or_default()
            .lines()
            .count()
    };
    let rt = runtime();
    rt.block_on(async {
        let jobs: Vec<_> = (0..2)
            .map(|i| {
                let core = Arc::clone(&core);
                let m =
                    BridgeMsg::from_json(&json!({"kind": "exec", "command": format!("echo {i}")}));
                tokio::spawn(async move { core.handle_exec(&m).await.to_json() })
            })
            .collect();
        for j in jobs {
            assert_eq!(j.await.unwrap()["exitCode"], 0);
        }
    });
    assert_eq!(probes(), 1);
    rt.block_on(core.prepare());
    send(&core, json!({"kind": "exec", "command": "true"}));
    assert_eq!(probes(), 2);
}

/// 프로파일은 파일로 쓰지 않는다 — 코어마다 텍스트를 들고 `sandbox-exec -p` 로 넘긴다(리뷰 F1). 프로파일 폴더는 비어 있다.
#[test]
fn no_profile_files_are_written() {
    let tmp = TmpDir::new();
    let mk = || {
        let mut h = host(&tmp, answer(ConfirmAnswer::Yes));
        h.sandbox_enabled = true;
        bare(&tmp.path, None).with_exec_host(h)
    };
    let (a, b) = (mk(), mk());
    let rt = runtime();
    rt.block_on(a.prepare());
    rt.block_on(b.prepare());
    let n = std::fs::read_dir(tmp.join("prof")).map_or(0, Iterator::count);
    assert_eq!(n, 0);
}

/// NUL 이 든 명령 — 확인은 받은 뒤 Node 의 인자 오류 문구(비샌드박스 args[1], 샌드박스 args[4] — 단계 0 실측).
#[test]
fn nul_command_is_node_arg_error_after_confirm() {
    let tmp = TmpDir::new();
    let asked = Arc::new(AtomicUsize::new(0));
    let n = Arc::clone(&asked);
    let confirm: ConfirmFn = Box::new(move |_| {
        n.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { ConfirmAnswer::Yes })
    });
    let c = bare(&tmp.path, None).with_exec_host(host(&tmp, confirm));
    let r = send(&c, json!({"kind": "exec", "command": "echo a\u{0}b"}));
    let want =
        "The argument 'args[1]' must be a string without null bytes. Received 'echo a\\x00b'";
    assert_eq!(r, json!({"ok": false, "error": want}));
    assert_eq!(asked.load(Ordering::SeqCst), 1);
    let mut h = host(&tmp, answer(ConfirmAnswer::Yes));
    h.sandbox_enabled = true;
    let c = bare(&tmp.path, None).with_exec_host(h);
    runtime().block_on(c.prepare());
    let r = send(&c, json!({"kind": "exec", "command": "echo a\u{0}b"}));
    assert_eq!(r["error"], want.replace("args[1]", "args[4]"));
}

/// 확인 사이에 실행 폴더가 사라지면 띄우기 실패 — 오류 문구 없이 exitCode 1(TS 그대로, §12-3).
#[test]
fn vanished_cwd_is_exit_code_one() {
    let tmp = TmpDir::new();
    std::fs::create_dir_all(tmp.join("sub")).unwrap();
    let sub = tmp.join("sub");
    let confirm: ConfirmFn = Box::new(move |_| {
        let _ = std::fs::remove_dir(&sub);
        Box::pin(async { ConfirmAnswer::Yes })
    });
    let c = bare(&tmp.path, None).with_exec_host(host(&tmp, confirm));
    let r = send(
        &c,
        json!({"kind": "exec", "command": "echo hi", "folder": "sub"}),
    );
    assert_eq!(
        r,
        json!({"ok": true, "stdout": "", "stderr": "", "exitCode": 1})
    );
}

const SECRETS: [(&str, &str); 3] = [
    ("OMK_COMPANION_API_KEY", "omk-conformance-secret-1"),
    ("GITHUB_TOKEN", "omk-conformance-secret-2"),
    ("OMK_BRIDGE_AUTO_APPROVE", "1"),
];

/// 자기 환경을 `<tmp>/<name>.env` 에 남기고 stdout 을 찍은 뒤 code 로 끝나는 가짜 실행 파일.
fn fake(tmp: &TmpDir, name: &str, stdout: &str, code: i32) {
    use std::os::unix::fs::PermissionsExt;
    let p = tmp.join(&format!("bin/{name}"));
    std::fs::create_dir_all(tmp.join("bin")).unwrap();
    let env_file = tmp.join(&format!("{name}.env"));
    std::fs::write(
        &p,
        format!("#!/bin/sh\n/usr/bin/env > '{env_file}'\nprintf '%s' '{stdout}'\nexit {code}\n"),
    )
    .unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn env_of(path: &str) -> Vec<(String, String)> {
    std::fs::read_to_string(path)
        .unwrap()
        .lines()
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.to_owned(), v.to_owned()))
        .collect()
}

fn assert_no_secrets(env: &[(String, String)], home: &str, what: &str) {
    for (k, _) in SECRETS {
        assert!(!env.iter().any(|(e, _)| e == k), "{what}: {k} 가 넘어갔다");
    }
    assert!(
        env.iter().any(|(k, v)| k == "HOME" && v == home),
        "{what}: HOME"
    );
    assert!(env.iter().any(|(k, _)| k == "PATH"), "{what}: PATH");
}

/// 비밀을 심은 호스트 환경 — PATH 맨 앞에 가짜 실행 파일 폴더.
fn secret_host(tmp: &TmpDir, confirm: ConfirmFn) -> ExecHost {
    let mut h = host(tmp, confirm);
    h.env.retain(|(k, _)| k != "PATH");
    h.env.push((
        "PATH".to_owned(),
        format!("{}:/usr/bin:/bin", tmp.join("bin")),
    ));
    h.env
        .extend(SECRETS.map(|(k, v)| (k.to_owned(), v.to_owned())));
    h
}

/// 빈 커밋 하나가 있는 레포 — 사용자 설정이 끼어들지 않는 git.
fn init_repo(repo: &str) {
    std::fs::create_dir_all(repo).unwrap();
    for args in [
        &["init", "-q"][..],
        &["commit", "-q", "--allow-empty", "-m", "init"][..],
    ] {
        let ok = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid"])
            .args(["-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(repo)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .status()
            .unwrap()
            .success();
        assert!(ok, "git {args:?}");
    }
}

/// 실제 git 앞에 끼우는 가짜 git — `body` 를 먼저 돌리고 실제 git 으로 넘어간다.
fn wrap_git(tmp: &TmpDir, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    let real = std::process::Command::new("sh")
        .args(["-c", "command -v git"])
        .output()
        .unwrap();
    let real = String::from_utf8(real.stdout).unwrap().trim().to_owned();
    std::fs::create_dir_all(tmp.join("bin")).unwrap();
    let p = tmp.join("bin/git");
    std::fs::write(&p, format!("#!/bin/sh\n{body}\nexec '{real}' \"$@\"\n")).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// worktree 의 git 자식 — 허용 목록 환경만(fixed-command-env.test.ts "worktree git").
#[test]
fn worktree_git_child_gets_no_secrets() {
    let tmp = TmpDir::new();
    let repo = tmp.join("repo");
    init_repo(&repo);
    let env_file = tmp.join("git.env");
    wrap_git(&tmp, &format!("/usr/bin/env > '{env_file}'"));
    let c = bare(&repo, None).with_exec_host(secret_host(&tmp, answer(ConfirmAnswer::No)));
    runtime().block_on(c.prepare());
    std::fs::remove_file(&env_file).unwrap(); // 탐지 git 의 기록은 지우고 worktree git 만 본다
    let r = send(
        &c,
        json!({"kind": "worktree", "op": "add", "taskId": "secret-env-1"}),
    );
    assert_eq!(r["ok"], true, "{r}");
    assert_no_secrets(&env_of(&env_file), &tmp.join("home"), "worktree git");
}

/// 샌드박스 git 탐지 — 허용 목록 환경만(fixed-command-env.test.ts "샌드박스 git 탐지").
#[test]
fn sandbox_git_probe_child_gets_no_secrets() {
    let tmp = TmpDir::new();
    fake(&tmp, "git", "/some/repo/.git", 0);
    let h = secret_host(&tmp, answer(ConfirmAnswer::No));
    // 샌드박스를 끄고 본다 — 탐지 프로파일은 쓰기를 막아 가짜 git 이 환경을 남기지 못한다.
    let got = runtime().block_on(omk_bridge_core::git_trust::detect_git(
        &tmp.path,
        &h.env,
        Platform::Darwin,
        false,
        &FsGate::new(15_000),
    ));
    assert_eq!(got, None); // 줄이 셋이 아니다
    assert_no_secrets(&env_of(&tmp.join("git.env")), &tmp.join("home"), "git 탐지");
}

/// worktree add 는 사용자 레포의 post-checkout 훅을 돌리지 않는다(core.hooksPath=/dev/null — 설계 2026-11-14 D-2).
#[test]
fn post_checkout_hook_does_not_run() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = TmpDir::new();
    let repo = tmp.join("repo");
    init_repo(&repo);
    let hook = format!("{repo}/.git/hooks/post-checkout");
    std::fs::write(
        &hook,
        format!("#!/bin/sh\n/usr/bin/env > '{}'\n", tmp.join("hook.env")),
    )
    .unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut h = secret_host(&tmp, answer(ConfirmAnswer::No));
    h.env.retain(|(k, _)| k != "PATH");
    h.env
        .push(("PATH".to_owned(), std::env::var("PATH").unwrap_or_default()));
    let c = bare(&repo, None).with_exec_host(h);
    runtime().block_on(c.prepare());
    let r = send(
        &c,
        json!({"kind": "worktree", "op": "add", "taskId": "abcdef12-hook"}),
    );
    assert_eq!(r["ok"], true, "{r}");
    assert!(!std::path::Path::new(&tmp.join("hook.env")).exists());
}

/// 시간 초과 때 직접 자식이 이미 끝났으면(뒤에 남긴 프로세스가 파이프를 쥠) 그 종료 코드와 그때까지의 출력 — Node
/// `execFile` 실측(24.22.2, timeout 400ms): `sleep 3 & echo fg` → 0·`fg\n`, `…; exit 3` → 3, `…; kill -9 $$` → 1.
/// 직접 자식이 살아 있는 시간 초과는 1.
/// 중단 사유(설계 2026-11-16 D1·§8 F4): 직접 자식의 종료 코드가 있으면(1·2줄) 문구·`timedOut` 없음, 없으면(3·4줄 —
/// 신호로 끝났거나 아직 살아 있음) stderr 끝에 시간 제한 문구와 `timedOut: true`.
#[test]
fn exec_timeout_after_child_exited_keeps_exit_code() {
    let tmp = TmpDir::new();
    let mut h = host(&tmp, answer(ConfirmAnswer::Yes));
    h.exec_timeout_ms = 400;
    let c = bare(&tmp.path, None).with_exec_host(h);
    let notice = exec_stop_notice(ExecStop::TimedOut, 400);
    for (cmd, stdout, code, stopped) in [
        ("sleep 3 & echo fg", "fg\n", 0, false),
        ("sleep 3 & echo fg; exit 3", "fg\n", 3, false),
        ("sleep 3 & echo fg; kill -9 $$", "fg\n", 1, true),
        ("echo p; sleep 3", "p\n", 1, true),
    ] {
        let t = std::time::Instant::now();
        let r = send(&c, json!({"kind": "exec", "command": cmd}));
        let want = if stopped {
            json!({"ok": true, "stdout": stdout, "stderr": notice, "exitCode": code, "timedOut": true})
        } else {
            json!({"ok": true, "stdout": stdout, "stderr": "", "exitCode": code})
        };
        assert_eq!(r, want, "{cmd}");
        assert!(t.elapsed() < std::time::Duration::from_secs(2), "{cmd}");
    }
}

/// 시간 초과 문구는 기존 stderr 뒤에 — 줄바꿈 없이 끝났으면 줄바꿈 하나를 먼저 넣는다(줄바꿈으로 끝났으면 그대로 잇는다).
#[test]
fn exec_timeout_notice_follows_stderr() {
    let tmp = TmpDir::new();
    let mut h = host(&tmp, answer(ConfirmAnswer::Yes));
    h.exec_timeout_ms = 400;
    let c = bare(&tmp.path, None).with_exec_host(h);
    let notice = exec_stop_notice(ExecStop::TimedOut, 400);
    for (cmd, stderr) in [
        ("echo -n err >&2; sleep 3", format!("err\n{notice}")),
        ("echo err >&2; sleep 3", format!("err\n{notice}")),
    ] {
        let r = send(&c, json!({"kind": "exec", "command": cmd}));
        assert_eq!(
            r,
            json!({"ok": true, "stdout": "", "stderr": stderr, "exitCode": 1, "timedOut": true}),
            "{cmd}"
        );
    }
}

/// 출력 상한 초과 — 자른 뒤 stderr 끝에 상한 문구, `truncated: true`, 종료 코드 1. 정상·0 아닌 종료·차단·거부에는 없다.
#[test]
fn exec_overflow_notice_and_plain_results() {
    let tmp = TmpDir::new();
    let c = bare(&tmp.path, None).with_exec_host(host(&tmp, answer(ConfirmAnswer::Yes)));
    let r = send(
        &c,
        json!({"kind": "exec", "command": "head -c 1048577 /dev/zero | tr '\\0' a"}),
    );
    assert_eq!(r["stdout"].as_str().map(str::len), Some(1_048_576));
    assert_eq!(
        (
            &r["ok"],
            &r["stderr"],
            &r["exitCode"],
            &r["truncated"],
            r.get("timedOut")
        ),
        (
            &json!(true),
            &json!(exec_stop_notice(ExecStop::Overflow, EXEC_TIMEOUT_MS)),
            &json!(1),
            &json!(true),
            None
        ),
        "{r}"
    );
    assert_eq!(
        send(&c, json!({"kind": "exec", "command": "echo ok"})),
        json!({"ok": true, "stdout": "ok\n", "stderr": "", "exitCode": 0})
    );
    assert_eq!(
        send(&c, json!({"kind": "exec", "command": "echo e >&2; exit 2"})),
        json!({"ok": true, "stdout": "", "stderr": "e\n", "exitCode": 2})
    );
    let r = send(&c, json!({"kind": "exec", "command": "sudo ls"}));
    assert_eq!(
        (r.get("timedOut"), r.get("truncated"), r.get("stderr")),
        (None, None, None),
        "{r}"
    );
    let no = bare(&tmp.path, None).with_exec_host(host(&tmp, answer(ConfirmAnswer::No)));
    assert_eq!(
        send(&no, json!({"kind": "exec", "command": "echo x"})),
        json!({"ok": false, "error": REJECTED, "exitCode": 126})
    );
}

/// worktree 의 git 도 `execFile` — git 이 파이프를 쥔 데몬을 남겨 시간 초과가 되어도 git 이 0 으로 끝났으면 성공(TS 그대로).
/// 훅은 더 돌지 않으므로(D-2) `worktree add` 때만 데몬을 남기는 가짜 git 으로 흉내 낸다(앞 네 인자는 고정 인자).
#[test]
fn worktree_git_timeout_after_exit_zero_is_success() {
    let tmp = TmpDir::new();
    let repo = tmp.join("repo");
    init_repo(&repo);
    wrap_git(
        &tmp,
        "if [ \"$5\" = worktree ] && [ \"$6\" = add ]; then sleep 8 & fi",
    );
    let mut h = host(&tmp, answer(ConfirmAnswer::No));
    h.env.retain(|(k, _)| k != "PATH");
    let path = std::env::var("PATH").unwrap_or_default();
    h.env
        .push(("PATH".to_owned(), format!("{}:{path}", tmp.join("bin"))));
    // add 안의 git 호출마다 이 제한을 받는다 — 느린 러너에서도 평소 git 은 넘지 않을 만큼.
    h.exec_timeout_ms = 2_000;
    let c = bare(&repo, None).with_exec_host(h);
    runtime().block_on(c.prepare());
    let t = std::time::Instant::now();
    let r = send(
        &c,
        json!({"kind": "worktree", "op": "add", "taskId": "abcdef12-daemon"}),
    );
    assert_eq!(r["ok"], true, "{r}");
    assert!(
        t.elapsed() < std::time::Duration::from_secs(6),
        "{:?}",
        t.elapsed()
    );
}

/// 탐지는 `execFileSync` — 직접 자식이 0 으로 끝났어도 시간 초과면 실패(실측: `execFileSync('/bin/bash',
/// ['-c','sleep 3 >&1 & echo fg'],{timeout:400})` 는 `ETIMEDOUT` 을 던진다). git 탐지 시간 제한 5초를 그대로 기다린다.
#[test]
fn git_probe_timeout_after_exit_zero_is_failure() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = TmpDir::new();
    std::fs::create_dir_all(tmp.join("bin")).unwrap();
    let p = tmp.join("bin/git");
    std::fs::write(&p, "#!/bin/sh\nsleep 8 &\necho /some/repo/.git\n").unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    let h = secret_host(&tmp, answer(ConfirmAnswer::No));
    let got = runtime().block_on(omk_bridge_core::git_trust::detect_git(
        &tmp.path,
        &h.env,
        Platform::Darwin,
        false,
        &FsGate::new(15_000),
    ));
    assert_eq!(got, None);
}
