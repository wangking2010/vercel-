# Open WebUI on Hugging Face Spaces (Docker SDK)
#
# Spaces 只给「一个容器、一个端口」，没有 docker daemon、没有 shell，
# 所以这里不用 compose，也不在其中再拉别的服务：直接基于官方镜像跑起来。
#
# 平台只接受 7860 端口，所以必须把 Open WebUI 的监听端口从 8080 改成 7860。

FROM ghcr.io/open-webui/open-webui:slim

ENV PORT=7860 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    TZ=Asia/Shanghai \
    WEBUI_AUTH=true \
    ENABLE_SIGNUP=true \
    DEFAULT_USER_ROLE=pending

# 免费档没有持久盘，/data 在休眠重建后会被清空；
# 付费开 Persistent Storage 后这个路径才会真正留住。目录先建好，保证可写。
RUN mkdir -p /data && chmod 777 /data

EXPOSE 7860
VOLUME ["/data"]

# 官方镜像自带 ENTRYPOINT（/app/backend/start.sh），它会读 $PORT 启动 uvicorn，
# 因此这里不覆盖 CMD/ENTRYPOINT，避免破坏其初始化流程。
