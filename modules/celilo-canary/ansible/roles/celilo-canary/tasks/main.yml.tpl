---
- name: Install nginx and health-probe runtime
  ansible.builtin.apt:
    name:
      - curl
      - nginx
    state: present
    update_cache: true

- name: Create canary web root
  ansible.builtin.file:
    path: /srv/celilo-canary
    state: directory
    owner: root
    group: root
    mode: "0755"

- name: Install canary page
  ansible.builtin.template:
    src: index.html.j2
    dest: /srv/celilo-canary/index.html
    owner: root
    group: root
    mode: "0644"
  notify: Reload nginx

- name: Install canary nginx site
  ansible.builtin.template:
    src: celilo-canary.conf.j2
    dest: /etc/nginx/sites-available/celilo-canary
    owner: root
    group: root
    mode: "0644"
  notify: Reload nginx

- name: Disable the default nginx site
  ansible.builtin.file:
    path: /etc/nginx/sites-enabled/default
    state: absent
  notify: Reload nginx

- name: Enable the canary nginx site
  ansible.builtin.file:
    src: /etc/nginx/sites-available/celilo-canary
    dest: /etc/nginx/sites-enabled/celilo-canary
    state: link
  notify: Reload nginx

- name: Validate nginx configuration
  ansible.builtin.command: nginx -t
  changed_when: false

- name: Enable and start nginx
  ansible.builtin.systemd:
    name: nginx
    enabled: true
    state: started
