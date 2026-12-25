# JupyterHub for kaldera notebooks: sign-in through the console, one locked-down server per person, reaching the
# platform only through the console's /api proxy. NOTEBOOKS_SPAWNER selects Docker (local) or Kubernetes.
#
#   KALDERA_IAM_URL         IAM as the hub reaches it, for checking tokens
#   KALDERA_CONSOLE_ORIGIN  the console origin that frames the hub (and JupyterLab)
#   NOTEBOOKS_PLATFORM_URL    where servers reach the console's /api proxy
#   NOTEBOOKS_IMAGE           the notebook server image
#   NOTEBOOKS_LIMITS          JSON: {"default": {"cpu": 1, "memory": "2G"}, "groups": {"<group>": {...}}}
#   NOTEBOOKS_IDLE_SECONDS    stop servers idle this long (default 3600)
#   JUPYTERHUB_CRYPT_KEY      encrypts the auth state that holds each person's platform token (required)
import json
import os
import sys

from kaldera_hub import ConsoleAuthenticator

c = get_config()  # noqa: F821

env = os.environ.get
origin = env("KALDERA_CONSOLE_ORIGIN", "http://localhost:5173")
platform = env("NOTEBOOKS_PLATFORM_URL", "http://platform-proxy:8080").rstrip("/")
data_dir = env("NOTEBOOKS_DATA_DIR", "/srv/jupyterhub/data")
limits = json.loads(env("NOTEBOOKS_LIMITS", '{"default": {"cpu": 1, "memory": "2G"}, "groups": {}}'))
frame_csp = f"frame-ancestors 'self' {origin}"

c.JupyterHub.authenticator_class = ConsoleAuthenticator
c.ConsoleAuthenticator.iam_url = env("KALDERA_IAM_URL", "http://host.docker.internal:8091")
c.ConsoleAuthenticator.console_origin = origin
c.Authenticator.enable_auth_state = True
c.Authenticator.allow_all = True
c.Authenticator.auth_refresh_age = 120
c.Authenticator.refresh_pre_spawn = True

c.JupyterHub.bind_url = "http://:8000"
c.JupyterHub.hub_ip = "0.0.0.0"
c.JupyterHub.db_url = env("NOTEBOOKS_DB_URL", f"sqlite:///{data_dir}/jupyterhub.sqlite")
c.JupyterHub.cookie_secret_file = f"{data_dir}/cookie_secret"
c.JupyterHub.tornado_settings = {"headers": {"Content-Security-Policy": frame_csp}}
c.JupyterHub.template_vars = {"announcement_login": "Open Notebooks from the console to sign in."}

c.Spawner.default_url = "/lab"
c.Spawner.notebook_dir = "~"
c.Spawner.args = [
    "--ServerApp.tornado_settings=" + json.dumps({"headers": {"Content-Security-Policy": frame_csp}}),
    "--ServerApp.terminals_enabled=True",
]
c.Spawner.environment = {
    "KALDERA_FDSN_URL": f"{platform}/api/fdsnws",
    "KALDERA_EVENTS_URL": f"{platform}/api/events",
    "KALDERA_REGISTRY_URL": f"{platform}/api/registry",
    "KALDERA_DATA_URL": f"{platform}/api/data",
    "KALDERA_INGEST_URL": f"{platform}/api/ingest",
    "KALDERA_PLATFORM_URL": platform,
}
c.Spawner.http_timeout = 120
c.Spawner.start_timeout = 300


async def apply_limits(spawner):
    """CPU and memory from the person's groups: the largest of the default and every group they belong to."""
    state = await spawner.user.get_auth_state() or {}
    chosen = dict(limits.get("default", {}))
    for g in state.get("groups", []):
        for k, v in limits.get("groups", {}).get(g, {}).items():
            chosen[k] = max(chosen.get(k, v), v, key=_size) if k == "memory" else max(chosen.get(k, v), v)
    spawner.cpu_limit = float(chosen.get("cpu", 1))
    spawner.mem_limit = chosen.get("memory", "2G")


def _size(v):
    units = {"K": 1 << 10, "M": 1 << 20, "G": 1 << 30, "T": 1 << 40}
    s = str(v).upper().rstrip("I").rstrip("B")
    return float(s[:-1]) * units[s[-1]] if s and s[-1] in units else float(s)


c.Spawner.pre_spawn_hook = apply_limits

if env("NOTEBOOKS_SPAWNER", "docker") == "kubernetes":
    c.JupyterHub.spawner_class = "kubespawner.KubeSpawner"
    c.JupyterHub.hub_connect_ip = env("NOTEBOOKS_HUB_SERVICE", "notebooks-hub")
    c.KubeSpawner.namespace = env("NOTEBOOKS_NAMESPACE", "kaldera-notebooks")
    c.KubeSpawner.image = env("NOTEBOOKS_IMAGE", "registry.kaldera.internal/notebook:latest")
    c.KubeSpawner.image_pull_policy = "IfNotPresent"
    c.KubeSpawner.uid = 1000
    c.KubeSpawner.gid = 100
    c.KubeSpawner.fs_gid = 100
    c.KubeSpawner.extra_labels = {"app.kubernetes.io/component": "notebook-server"}
    c.KubeSpawner.automount_service_account_token = False
    c.KubeSpawner.service_account = None
    c.KubeSpawner.container_security_context = {
        "runAsNonRoot": True,
        "allowPrivilegeEscalation": False,
        "readOnlyRootFilesystem": True,
        "capabilities": {"drop": ["ALL"]},
        "seccompProfile": {"type": "RuntimeDefault"},
    }
    c.KubeSpawner.storage_pvc_ensure = True
    c.KubeSpawner.pvc_name_template = "home-{username}"
    c.KubeSpawner.storage_capacity = env("NOTEBOOKS_HOME_SIZE", "10Gi")
    if env("NOTEBOOKS_STORAGE_CLASS"):
        c.KubeSpawner.storage_class = env("NOTEBOOKS_STORAGE_CLASS")
    c.KubeSpawner.volumes = [
        {"name": "home", "persistentVolumeClaim": {"claimName": "home-{username}"}},
        {"name": "tmp", "emptyDir": {"sizeLimit": "1Gi"}},
    ]
    c.KubeSpawner.volume_mounts = [
        {"name": "home", "mountPath": "/home/researcher"},
        {"name": "tmp", "mountPath": "/tmp"},
    ]
else:
    c.JupyterHub.spawner_class = "dockerspawner.DockerSpawner"
    c.JupyterHub.hub_connect_ip = env("NOTEBOOKS_HUB_HOST", "jupyterhub")
    c.DockerSpawner.image = env("NOTEBOOKS_IMAGE", "kaldera/notebook:dev")
    c.DockerSpawner.network_name = env("NOTEBOOKS_DOCKER_NETWORK", "kaldera-notebooks")
    c.DockerSpawner.use_internal_ip = True
    c.DockerSpawner.remove = True
    c.DockerSpawner.name_template = "kaldera-notebook-{username}"
    c.DockerSpawner.volumes = {"kaldera-notebook-home-{username}": "/home/researcher"}
    c.DockerSpawner.extra_host_config = {
        "cap_drop": ["ALL"],
        "security_opt": ["no-new-privileges"],
        "read_only": True,
        "tmpfs": {"/tmp": "size=512m"},
        "pids_limit": 512,
    }

c.JupyterHub.services = [
    {
        "name": "idle-culler",
        "command": [sys.executable, "-m", "jupyterhub_idle_culler", f"--timeout={env('NOTEBOOKS_IDLE_SECONDS', '3600')}"],
    }
]
c.JupyterHub.load_roles = [
    {
        "name": "idle-culler",
        "scopes": ["list:users", "read:users:activity", "read:servers", "delete:servers"],
        "services": ["idle-culler"],
    }
]
