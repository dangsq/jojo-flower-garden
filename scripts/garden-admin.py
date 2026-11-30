#!/usr/bin/env python3
"""Moderate the garden using the owner's local CloudBase CLI login."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import uuid

ROOT = Path(__file__).resolve().parents[1]


def execute(sql):
    env = dict(os.environ)
    env["PATH"] = str(Path.home() / ".local/bin") + os.pathsep + env.get("PATH", "")
    cli = shutil.which("tcb", path=env["PATH"])
    if not cli:
        raise SystemExit("请先安装 CloudBase CLI 并执行 tcb login。")
    project = json.loads((ROOT / ".cloudbase/project.json").read_text())
    result = subprocess.run(
        [cli, "db", "execute", "--env-id", project["envId"], "--region", project["region"],
         "--sql", sql, "--json"], cwd=ROOT, env=env, text=True, capture_output=True,
    )
    if result.returncode:
        raise SystemExit(result.stderr or result.stdout)
    print(result.stdout)


def main():
    parser = argparse.ArgumentParser(description="查看举报，或下架/恢复一件作品；需要管理员的 tcb 登录。")
    parser.add_argument("action", choices=["reports", "hide", "restore"])
    parser.add_argument("id", nargs="?")
    parser.add_argument("--yes", action="store_true", help="已确认作品 ID 后执行")
    args = parser.parse_args()
    if args.action == "reports":
        execute("""SELECT w.id, w.name, w.status, count(r.work_id) AS report_count,
          jsonb_agg(jsonb_build_object('reason', r.reason, 'createdAt', r.created_at)
          ORDER BY r.created_at DESC) AS reports
          FROM public.garden_works w JOIN public.garden_reports r ON r.work_id = w.id
          WHERE w.status <> 'deleted'
          GROUP BY w.id ORDER BY count(r.work_id) DESC, w.created_at DESC LIMIT 100""")
        return
    try:
        work_id = str(uuid.UUID(args.id or ""))
    except ValueError:
        raise SystemExit("请提供准确的作品 UUID。")
    if not args.yes:
        execute("SELECT id, name, status FROM public.garden_works WHERE id = '" + work_id + "'::uuid")
        raise SystemExit("核对上方作品后，在命令末尾添加 --yes 执行。")
    status = "hidden" if args.action == "hide" else "published"
    execute("UPDATE public.garden_works SET status = '" + status + "', updated_at = now() "
            "WHERE id = '" + work_id + "'::uuid AND status <> 'deleted' RETURNING id, name, status")


if __name__ == "__main__":
    main()
