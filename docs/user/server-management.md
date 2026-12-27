# Server management

See and manage a Linux server: its services (which are running, which have failed and why; start, stop or restart them), its Docker or Podman containers, the Kubernetes clusters it can reach, its processes, and what fills its disks. Setu uses the server's own tools (`systemctl`, `journalctl`, `docker` or `podman`, `ps`, `kill`, `df`, `du`) over SSH, so **nothing is installed on the server**. Every change shows you the exact command first and waits for your yes.

Open the **Servers** view from the side navigation (in both layouts), or the command palette (`Go to server management`). It can be turned off in Settings → Features (`serverManagement`).

![The services on a server, with a failed one open](images/server-services.png)

Pick a saved host at the top right, then a tab: **Services**, **Containers**, **Images**, **Kubernetes**, **Processes**, **Disk** or **Keys**. Setu remembers the host and the tab.

## Services

 Setu lists every service systemd has loaded, and those that are installed but not loaded (for example, turned off at boot and never started).

| In the list | Means |
|---|---|
| Green dot, **Running** | The service is up. **Done (ran once)** is a job that ran and finished without trouble. |
| Red dot, **Failed** | It stopped with an error. Open it to see why in its logs. |
| Hollow dot, **Stopped** | Not running. |
| Amber dot, **Starting** / **Stopping** | systemd is in the middle of it. |
| **Masked** | Turned off completely by an administrator; nothing can start it. |

Type in **Filter services** to find one by name or description, and use **All**, **Running**, **Failed** and **Stopped** to narrow the list (each shows how many). Press ↻ to read the list again.

Click a service to see its status: its main process, since when it runs, memory, tasks, how often systemd restarted it, whether it starts at boot, and its unit file.

## Logs

Under the status are the service's newest journal lines. Choose how many (**Last 50** to **Last 5000**) and which (**All lines**, **Warnings and errors**, **Errors only**). The line under the logs shows the exact command Setu ran.

If the logs only show a hint about "messages from other users and the system", your login may not read the system journal. Turn on **Use sudo**, or ask for your user to be added to the `systemd-journal` (or `adm`) group.

## Changing a service

The buttons offer only what makes sense now:

| Button | Runs | Does |
|---|---|---|
| **Start** | `systemctl start` | Starts it now. |
| **Restart** | `systemctl restart` | Stops and starts it. Connections to it drop for a moment. |
| **Reload** | `systemctl reload` | Asks it to read its settings again without stopping (not every service can). |
| **Stop** | `systemctl stop` | Stops it until it is started again. |
| **Start at boot** | `systemctl enable` | It starts each time the server boots. It does not start it now. |
| **Not at boot** | `systemctl disable` | It no longer starts at boot. It keeps running now. |

Before anything runs, Setu shows what will happen and the **exact command**, and waits. Stopping or restarting the service you log in with (`ssh`, `sshd`) or the network or firewall warns you that you could lose access.

![Setu shows the exact command and asks first](images/server-confirm.png)

Afterwards you see whether it worked and what the command printed, and the status and logs are read again. When it fails, Setu says why in plain words where it can (for example, that it needs administrator rights).

### Use sudo

Most changes need administrator rights. Tick **Use sudo** and Setu puts `sudo -n` in front of the commands (reads too, so you can see the system journal). `-n` means sudo fails at once instead of asking for a password: **Setu never types a password into sudo.** It works where your user may run `systemctl` and `journalctl` with sudo without a password. A line like this in `sudoers` (edit it with `visudo`) allows just those two:

```
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl, /usr/bin/journalctl
```

If sudo wants a password, Setu tells you so; run the command in a terminal instead.

## Containers

The **Containers** tab lists the containers on the server, running or not, using the `docker` command (or `podman` when the server has no Docker). Nothing is installed on the server; a server with neither says so.

![Containers on a server grouped by Compose project, with live CPU and memory](images/server-containers.png)

| In the list | Means |
|---|---|
| Green dot, **Running** | Up. **Running, healthy** when the image has a health check and it passes. |
| Red dot, **Unhealthy** / **Stopped (exit 137)** / **Dead** | Something is wrong: a failing health check, or it stopped with an error code. |
| Hollow dot, **Stopped (exit 0)** / **Created, not started** | Not running, without an error. |
| Amber dot, **Starting** / **Restarting** | In the middle of it. |

Containers that belong to a **Docker Compose** project are listed together under the project's name, with how many are running and stopped; click the name to fold the group away. The rest are under **Other containers**. Running containers show their **CPU** and **memory** on the right (for example `3% · 120 MiB`), read with `docker stats --no-stream` every 5 seconds while the tab is on screen, and the open container shows its memory against its limit (`120 MiB of 1.9 GiB (6%)`). CPU is a share of one core, so a busy container on a big server can pass 100%.

Type in **Filter by name, image or id** and use **All**, **Running**, **Stopped** and **Problems** to narrow the list. Click a container to see its image, id, status, ports, when it started and stopped, its exit code (and whether it ran out of memory), how often it was restarted and its restart policy, its Docker Compose project and service, its networks and its mounts. Under that are its newest log lines (**Last 50** to **Last 5000**, with times), output and errors together, and the exact command Setu ran.

**Start**, **Stop** and **Restart** work like a service change: Setu shows the exact command (for example `docker restart web`), asks, runs it and shows what happened. A container that belongs to a Compose project gets a reminder that others may depend on it and that `docker compose up` brings it back.

### A shell inside a container

This is experimental and **off by default**: turn on **Shell inside a container** in **Settings → Features** first. After that, a running container has **Open shell**, with a choice of `sh` (found in nearly every image), `bash` or `ash`.

![Setu asks before opening a shell inside a container](images/server-container-shell.png)

Setu shows the exact command (for example `docker exec -it -- web sh`) and warns that you will be inside the container as its default user, which is often root. It asks every time. When you agree, a new terminal tab named "web on prod-1" opens inside the container. It uses its own SSH connection to the host and the same login as everything else, and **Use sudo** works as it does for other changes (`sudo -n`). Typing `exit` closes the shell. Setu never stores or logs what you type or see there. In Setu Enterprise, the session is recorded when your organization records sessions.

### Images

The **Images** tab lists the images on the server with their size, when they were made and which containers use them. **All**, **In use**, **Unused** and **Dangling** narrow the list; a *dangling* image is an untagged one that no container uses, usually left over from a build.

![Images on a server, with one that two containers use open](images/server-images.png)

Setu cleans up carefully:

- **Remove image** appears only for an image that no container uses, running or stopped, and removes it by its full id (`docker image rm 3f4a…`). Setu never adds `--force`, so if a container started from it in the meantime, or it has more than one name, Docker keeps it and Setu tells you why.
- **Remove dangling images** runs `docker image prune -f`. The `-f` only skips Docker's own "are you sure?", because Setu has already asked you. Without `-a`, only dangling images go and tagged images are kept.

Setu never removes volumes, networks or build cache, and never runs `docker system prune`.

Setu never reads a container's environment variables or command line, which often hold passwords: only the fields above are asked for.

If your user may not talk to Docker, Setu says so: turn on **Use sudo** (`sudo -n docker …`, so allow it without a password in sudoers) or add your user to the `docker` group. Removing containers and acting on a whole Compose project are not planned yet.

## Kubernetes

The **Kubernetes** tab shows the clusters this host can reach with `kubectl`: pick a control-plane node, or the bastion you normally run `kubectl` on. It is **read-only** unless you turn on [changes and port-forward](#changing-a-workload-and-forwarding-a-port).

Your cluster credentials stay on that host. Setu runs the `kubectl` already there (or `k3s kubectl`), copies no kubeconfig to this computer and installs nothing.

![Workloads in a namespace, with two that need a look](images/server-kubernetes.png)

- **Cluster** lists the contexts in the kubeconfig of the user you log in as, starting with the current one. Every command names the cluster you picked, so somebody switching contexts on the host does not move Setu to another one.
- **Namespace** starts at the context's own namespace, else at all of them. If your login may not list namespaces, type the one you may read and press Enter.
- **Workloads** lists Deployments, StatefulSets, DaemonSets, Jobs and CronJobs with how many pods are ready. Pick one to see its pods. Jobs made by a CronJob are kept with it, and it says when the last run failed.
- **Pods** uses the same words as `kubectl get pods` (`CrashLoopBackOff`, `ImagePullBackOff`, `Init:0/1`).
- **Events** puts warnings first. Clusters usually keep events for an hour.

**Problems** narrows a list to what failed, has fewer pods ready than it should, or has been starting for more than two minutes. ↻ reads everything again; nothing refreshes on its own.

Pick a pod to see its containers, its newest log lines and its events. The logs open at the container in trouble. **Before last restart** shows the logs of the run before, which often say why a container crashed.

![A crashing pod: its containers, logs and events](images/server-kubernetes-pod.png)

Setu never reads Secrets, ConfigMaps, annotations, or a container's environment, command or arguments. Logs and events are shown as your applications wrote them, so they can hold whatever was printed there; Setu does not save them.

If something may not be read, Setu says what, next to the rest. If the kubeconfig belongs to root (as on a k3s server), turn on **Use sudo**: `kubectl` then uses root's login to the cluster, which is often a full administrator, so prefer a kubeconfig of your own with read-only rights. `KUBECONFIG` set only in your shell's profile is not seen here, because Setu does not start a login shell; put the file at `~/.kube/config`.

### Changing a workload and forwarding a port

This part is experimental and **off by default**. Turn on **Kubernetes changes and port-forward** in Settings → Features; the tab then says *Changes ask first* in place of *Read-only*, and buttons appear on a workload and on a pod.

![A Deployment with its Restart, Scale and Forward a port buttons](images/server-kubernetes-changes.png)

| Button | On | What it runs |
|---|---|---|
| **Restart** | Deployment, StatefulSet, DaemonSet | `kubectl rollout restart`: the pods are replaced a few at a time, following the workload's own update settings |
| **Scale…** | Deployment, StatefulSet | `kubectl scale`, to between 0 and 1000 pods. Scaling to 0 stops the app, and Setu says so |
| **Delete pod** | Pod | `kubectl delete pod`, never forced. A pod that belongs to a workload is made again; Setu warns when a pod belongs to nothing and will be gone for good |
| **Forward a port…** | Deployment, StatefulSet, pod | `kubectl port-forward`: opens a port of the pod on this computer |

Every change shows the exact command, with the cluster and namespace in it, and runs only after you agree. Then the tab reads the lists again a few times, so you can watch the pods change; press ↻ to go on watching.

![Scaling a Deployment: what will happen and the exact command](images/server-kubernetes-scale.png)

If an autoscaler or a colleague changed the number of pods after you opened the tab, scaling is refused; press ↻ and look again. If the answer to a change never comes (the connection dropped, or the cluster took too long), Setu says it may still have gone through: read the workload again before you repeat it. What you may change is decided by your login to the cluster, and a refusal is shown as the cluster wrote it.

**Forward a port…** suggests the ports the pod says it listens on and a free port on this computer.

![Forwarding port 80 of a Deployment to port 8080 on this computer](images/server-kubernetes-forward.png)

Setu runs `kubectl port-forward` on the host and carries its port here through SSH, so the cluster login still never leaves the host. While it runs, any program on this computer can reach the pod at `localhost:8080`, and so can anyone logged in to that host, on the port `kubectl` opened there. The forward is saved in [Tunnels](tunnels.md#kubernetes-port-forwards), where you stop, start, edit or delete it.

## Processes

The **Processes** tab lists what runs on the server, busiest first (or **Most memory first**): process id, user, CPU, share of memory, memory in use, how long it has run, and the command's name. Type to filter by name, user or process id; ↻ reads the list again. Up to 500 processes are listed.

Only the command's **name** is read, never its arguments, which can hold passwords. CPU is averaged over each process's whole life, the way `ps` counts it; for live figures use [Monitoring](monitoring.md).

Pick a process to stop it:

| Button | Runs | Does |
|---|---|---|
| **Stop** | `kill -TERM <pid>` | Asks it to stop; it can finish and clean up first. Try this first. |
| **Kill** | `kill -KILL <pid>` | Stops it at once, with no clean-up. Use it when Stop did not work. |

As with services, Setu shows the exact command and asks first, and warns before stopping what keeps the server up or reachable (`sshd`, `systemd`, the network). The system itself (process 1) cannot be stopped from here. Your own processes need no sudo; other users' need **Use sudo** (and sudo allowed to run `kill` without a password).

## Disk

The **Disk** tab shows each disk (not memory-backed or snap file systems): where it is mounted, its type and device, a bar, and how much is used and free. The bar turns amber from 80% and red from 90%.

To find what fills a disk, press **What uses it**, or type a folder and press **Measure**. Setu lists the folders in it, biggest first, staying on that disk (like `du -x -d 1`). Click a folder to go into it; use the path above the list or ↑ to go back up. Measuring a big folder can take up to a minute; folders you may not read are left out, so turn on **Use sudo** to see everything (sudo must be allowed to run `timeout` and `du` without a password). It only reads: nothing is deleted.

![What uses the space in /var](images/server-disk.png)

## Keys

The **Keys** tab shows who may log in to the server with an SSH key, as the user Setu logs in as: the keys in that user's `~/.ssh/authorized_keys`. Each key shows its comment (often who it belongs to), its type, its fingerprint (the same `SHA256:…` that `ssh-keygen -l` prints, so you can compare it with the key on someone's computer), its line in the file, and any limits on it in plain words (*only from 10.0.0.0/8*, *no terminal*, *runs one fixed command*). Type to filter by comment, fingerprint or type.

![The keys allowed to log in to web-01](images/server-keys.png)

**To add a key**, paste a public key (one line from a `.pub` file, like `ssh-ed25519 AAAA… sam@laptop`) under **Add a key**. Setu checks it on your computer first and shows its comment and fingerprint; it refuses anything that is not one well-formed public key, a key already in the file, and keys with options. If you paste a **private** key by mistake, Setu clears it at once and tells you: never paste a private key anywhere. Press **Add key…**, check the fingerprint in the confirmation, and agree.

**To remove a key**, press **Remove…** beside it. The confirmation names the key and its fingerprint and warns you; if it is the only key in the file it says so, because nobody could log in as that user with a key afterwards, and that may include you. Sessions already open stay open.

How Setu changes the file, so a change cannot lock you out halfway:

- It writes the new file next to the old one, reads it back to make sure it arrived whole, and only then swaps it in. A dropped connection leaves the old file as it was.
- Every other line (comments, blank lines, keys it cannot read) is kept exactly as written.
- If the file changed on the server after Setu read it, a removal is refused ("authorized_keys changed since it was read") and the list is read again, so the wrong line is never removed.
- The file keeps its permissions, without group or other write access (which would make sshd ignore it). If the user has no file yet, adding a key creates `~/.ssh` (0700) and the file (0600).

Keys are read and written over SFTP as the login user. **Use sudo** does not apply here: to manage another user's keys, log in as that user. Setu manages `~/.ssh/authorized_keys` only; a server that keeps keys elsewhere (`AuthorizedKeysFile` in `sshd_config`) is not covered.

## Good to know

- Logins work like tunnels and monitoring: the key, agent or saved password is used without asking, and the server's host key must already be trusted (connect once from **Hosts**). Setu keeps the connection for five minutes so moving between services is quick.
- A build of Setu for an organization may refuse some changes by policy, and may record each change (who, which command, where, when and whether it worked; never the output). It may also refuse reads, changes and port-forwards on a Kubernetes cluster, and record who opened a cluster, read logs, changed something or forwarded a port there.
- Services need systemd, containers need Docker or Podman, and the Kubernetes tab needs `kubectl` or k3s. On a server without them, Setu says so.
