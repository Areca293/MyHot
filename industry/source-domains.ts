// Reviewed feeds and repository owners from sources.json and additional-sources.json.
// These describe a source's coverage. The editorial pipeline classifies each article independently.
import { DOMAINS } from "./taxonomy.ts";

type Domain = (typeof DOMAINS)[number]["tag"];
const feeds: Partial<Record<Domain, string>> = {
  "domain:ai-ml": `
    rss-openai-news rss-google-deepmind rss-google-research rss-hugging-face rss-aws-ml rss-github-ai rss-mistral rss-bair
    rss-the-verge-ai rss-techcrunch-ai rss-ars-technica-ai rss-mit-tech-review-ai rss-the-decoder rss-import-ai rss-latent-space
    web-anthropic-engineering web-anthropic-news web-cohere web-perplexity web-ollama web-vllm web-langchain web-pytorch
    web-transformers-releases web-langgraph-releases web-register-ai web-ieee-ai web-infoq-ai web-openrouter web-allen-ai
    web-xai-news web-epoch-ai web-deepseek-updates web-kimi-research web-minimax-research web-black-forest-labs web-elevenlabs
    web-european-commission-ai web-kimi-news rss-cloudflare-ai rss-meta-engineering-ai rss-interconnects rss-wired-ai
    rss-ahead-of-ai rss-mlcommons rss-microsoft-copilot rss-404media-ai rss-actu-ia rss-ai-alliance rss-ai-snake-oil
    rss-ai-supremacy rss-ai-tidbits rss-aihub rss-airbnb-ml rss-alignment-forum rss-amazon-science rss-analytics-vidhya
    rss-apple-ml rss-arc-prize rss-aws-cn-ai rss-aws-genai rss-azure-ai rss-bens-bites rss-blog-google-ai rss-chinai
    rss-cisco-ai rss-cloudflare-workers-ai rss-cmu-ml rss-crunchbase-ai rss-dropbox-ml rss-eleuther-ai rss-engadget-ai
    rss-eugene-yan rss-fast-ai rss-google-cloud-ai rss-heise-ai rss-hf-daily-papers rss-ibm-research-ai rss-infoworld-ai
    rss-instacart-ml rss-jetbrains-ai rss-kdnuggets rss-last-week-in-ai rss-lede-jp-ai rss-lf-ai-data rss-lobsters-ai
    rss-machinelearningmastery rss-microsoft-devblogs-ai rss-microsoft-dotnet-ai rss-microsoft-foundry rss-mit-ai-news
    rss-nature-ml rss-netflix-tech-ai rss-one-useful-thing rss-physorg-ai rss-pinterest-ml rss-pyimagesearch rss-qbitai
    rss-qwen rss-redhat-ai rss-redwood-research rss-replicate rss-roboflow-blog rss-rundown-ai rss-runpod rss-sciencedaily-ai
    rss-siliconangle-ai rss-snorkel-ai rss-stability rss-stanford-crfm rss-techdirt-ai rss-techxplore-ai rss-thenewstack-ai
    rss-tldr-ai rss-together-ai rss-towards-ai rss-transformer-circuits rss-understanding-ai rss-weights-biases rss-xataka-ai
    rss-zdnet-ai rss-zenml-blog rss-zhuan-ai rss-zvi-ai web-anthropic-research web-cognition web-grok-news web-recraft
    rss-ieee-spectrum-ai rss-amd-rocm
    json-stackoverflow-llm rss-youtube-openai rss-youtube-deepmind rss-youtube-anthropic rss-youtube-nvidia-dev
    rss-youtube-huggingface rss-youtube-karpathy rss-youtube-two-minute-papers rss-youtube-ai-explained json-youtube-ai-search`,
  "domain:developer-tools": `
    rss-rust-blog rss-go-blog rss-python-insider rss-v8-blog rss-chrome-developers rss-webkit-blog rss-zed-blog
    rss-github-blog rss-armin-ronacher rss-onevcat rss-mozilla-hacks web-qwen-code web-zai-zcode web-cursor web-codex-releases
    rss-github-copilot-changelog rss-jetbrains-ai json-stackoverflow-hot rss-youtube-fireship`,
  "domain:software-engineering": `
    rss-aws-architecture-blog rss-aws-devops-blog rss-datadog-engineering rss-netflix-techblog rss-shopify-engineering
    rss-dropbox-engineering rss-slack-engineering rss-discord-engineering`,
  "domain:systems": "rss-linux-kernel-releases rss-lwn-net rss-amd-rocm",
  "domain:data": `
    rss-aws-database-blog rss-postgresql-news rss-mariadb-blog rss-redis-blog rss-elastic-blog rss-mongodb-blog
    rss-databricks rss-duckdb-ai rss-lancedb-blog rss-pinecone-blog rss-qdrant-blog rss-vespa-blog rss-weaviate-blog
    rss-lf-ai-data`,
  "domain:cloud-native": `
    rss-kubernetes-blog rss-cncf-blog rss-docker-blog rss-hashicorp-blog rss-grafana-blog rss-aws-architecture-blog
    rss-aws-devops-blog rss-cloudflare-blog rss-datadog-engineering`,
  "domain:network-distributed": "rss-cloudflare-blog rss-kubernetes-blog",
  "domain:security": `
    rss-mozilla-security-blog rss-aws-security-blog rss-cisa-advisories rss-krebs-on-security rss-schneier-on-security
    rss-google-project-zero rss-microsoft-threat-intelligence rss-cisco-talos rss-unit-42
    json-cisa-kev json-ghsa-critical json-ghsa-high rss-zdi-advisories rss-cvefeed-high rss-ubuntu-usn rss-debian-dsa
    rss-chrome-releases rss-google-security-blog rss-github-security-blog rss-bleepingcomputer rss-thehackernews
    rss-therecord-media rss-darkreading rss-devto-security`,
  "domain:open-source": `
    rss-google-open-source-blog rss-aws-open-source-blog rss-github-blog rss-linux-kernel-releases rss-lwn-net
    rss-rust-blog rss-go-blog rss-python-insider rss-postgresql-news rss-kubernetes-blog rss-cncf-blog`,
  "domain:agents": `
    rss-model-context-protocol rss-langchain-changelog rss-langwatch-blog web-langchain web-langgraph-releases web-cursor
    web-codex-releases web-qwen-code web-zai-zcode rss-github-copilot-changelog web-cognition
    rss-skills-anthropics rss-skills-openai rss-skills-vercel rss-skills-huggingface
    rss-skills-addyosmani rss-skills-obsidian rss-skills-kdense rss-skills-alirezarezvani rss-skills-jimliu
    rss-skills-khazix rss-skills-composio rss-skills-travisvn rss-devto-agents rss-devto-mcp`,
};

const owners: Partial<Record<Domain, string>> = {
  "domain:ai-ml": `
    openai anthropics huggingface pytorch tensorflow keras-team jax-ml vllm-project sgl-project ggml-org ollama ultralytics
    mlflow qwenlm deepseek-ai onnx onnxruntime microsoft/onnxruntime 567-labs/instructor abetlen/llama-cpp-python
    ai-hypercomputer/maxtext arize-ai axolotl-ai-cloud/axolotl bentoml berriai/litellm bitsandbytes-foundation/bitsandbytes
    clearml cohere-ai comfy-org confident-ai/deepeval dao-ailab/flash-attention deepset-ai/haystack deepspeedai/deepspeed
    espnet explosion farama-foundation flashinfer-ai google-deepmind google/flax googleapis/js-genai googleapis/python-genai
    gradio-app/gradio invoke-ai internlm/lmdeploy kornia kvcache-ai/ktransformers lightning-ai lightricks/ltx-2
    mistralai ml-explore mlc-ai/web-llm modelcloud/gptqmodel modelscope mozilla-ai/llamafile mudler/localai nvidia-nemo
    nvidia/tensorrt-llm nvidia/megatron-lm nvidia/model-optimizer nvidia/transformerengine nvidia/cutlass nvidia/garak
    open-compass/opencompass open-edge-platform/anomalib opencv openrlhf openvinotoolkit optuna paddlepaddle
    pyannote/pyannote-audio roboflow rocm/aiter scikit-learn stanfordnlp triton-inference-server triton-lang/triton
    unstructured-io/unstructured verl-project/verl vibrantlabsai/ragas wandb xorbitsai/inference zenml-io/zenml
    automatic1111/stable-diffusion-webui hiyouga/llamafactory hpcaitech/colossalai microsoft/graphrag google-ai-edge/mediapipe
    tesseract-ocr/tesseract fastai systran/faster-whisper m-bain/whisperx shap/shap pyg-team/pytorch_geometric
    lightgbm-org/lightgbm mlfoundations/open_clip dlr-rm/stable-baselines3 speechbrain/speechbrain autogluon
    dmlc/xgboost kserve/kserve kvcache-ai/mooncake kevinmusgrave/pytorch-metric-learning kedro-org/kedro`,
  "domain:developer-tools": `
    rust-lang golang python pypa astral-sh microsoft/typescript denoland oven-sh evanw/esbuild biomejs zed-industries neovim
    helix-editor swc-project sveltejs/svelte webpack/webpack julialang/julia babel/babel ziglang/zig vlang/v ruby/ruby
    oxc-project/oxc gleam-lang/gleam crystal-lang/crystal assemblyscript/assemblyscript verdaccio/verdaccio tooljet/tooljet
    quarkusio/quarkus gopherjs/gopherjs web-infra-dev/rspack reasonml/reason goplus/xgo parcel-bundler/lightningcss
    arktypeio/arktype rescript-lang/rescript haxefoundation/haxe ocaml/ocaml scala/scala3 ponylang/ponyc luau-lang/luau
    chakra-ui/panda gatsbyjs/gatsby shadcn-ui/ui jhipster/generator-jhipster builderio/mitosis alamofire/alamofire
    tokio-rs/tokio markedjs/marked python-trio/trio pocoproject/poco halide/halide go-kratos/kratos`,
  "domain:software-engineering": `
    pytest-dev jenkinsci dagger argo-cd gogs/gogs conductor-oss/conductor temporalio/temporal cadence-workflow/cadence
    hatchet-dev/hatchet pydantic/logfire netdata/netdata victoriametrics/victoriametrics vectordotdev/vector pixie-io/pixie
    traceloop/openllmetry googlecontainertools/skaffold googlecontainertools/jib kubescape/kubescape chaos-mesh/chaos-mesh`,
  "domain:systems": `
    torvalds systemd nixos bpftrace rust-vmm containerd opencontainers libuv/libuv x64dbg/x64dbg reactos/reactos redox-os/redox
    gvisor/gvisor siderolabs/talos bottlerocket-os/bottlerocket ublue-os/bazzite ravynsoft/ravynos tock/tock wazero/wazero
    wasmedge/wasmedge rocm/rocm-systems podman-container-tools/podman abiosoft/colima`,
  "domain:data": `
    postgres postgrest duckdb mariadb redis valkey-io mongodb elastic opensearch-project clickhouse apache/spark apache/kafka
    apache/arrow qdrant qdrant-labs lancedb weaviate pandas-dev/pandas pola-rs/polars milvus-io supabase/supabase
    dbeaver/dbeaver metabase/metabase pingcap/tidb drawdb-io/drawdb typeorm/typeorm surrealdb/surrealdb meta/rocksdb
    dragonflydb/dragonfly influxdata/influxdb chroma-core/chroma clockworklabs/spacetimedb tursodatabase taosdata/tdengine
    dolthub/dolt sqlitebrowser/sqlitebrowser timescale/timescaledb neondatabase/neon pubkey/rxdb chartdb/chartdb typicode/lowdb
    dgraph-io vitessio/vitess golang-migrate/migrate rqlite/rqlite questdb/questdb neo4j/neo4j electric-sql/pglite realm/realm-swift
    dotnet/efcore dexie/dexie.js kysely-org/kysely geldata/gel sql-js/sql.js trinodb/trino dbcli citusdata/citus
    vesoft-inc/nebula starrocks/starrocks manticoresoftware/manticoresearch pressly/goose ferretdb/ferretdb dicedb/dicedb
    yugabyte/yugabyte-db falkordb/falkordb oceanbase/oceanbase flyway/flyway databendlabs/databend greptimeteam/greptimedb
    materializeinc/materialize pachyderm/pachyderm dagster-io/dagster apache/airflow prefecthq/prefect`,
  "domain:cloud-native": `
    kubernetes kubernetes-sigs docker moby containerd opencontainers helm argoproj prometheus grafana opentelemetry hashicorp
    istio cilium cert-manager falcosecurity portainer/portainer derailed/k9s k3s-io/k3s kserve/kserve kubeflow
    dokku/dokku goharbor/harbor rancher/rancher openfaas/faas dapr/dapr pulumi/pulumi ahmetb/kubectx labring/sealos
    rook/rook meshery/meshery crossplane/crossplane siderolabs/talos easzlab/kubeasz loft-sh/vcluster kedacore/keda
    stakater/reloader velero-io/velero openebs/openebs fission/fission longhorn/longhorn kubeedge/kubeedge
    alexellis/k3sup projectcalico/calico goodrain/rainbond googlecontainertools`,
  "domain:network-distributed": `
    cilium istio envoyproxy etcd etcd-io/etcd coredns traefik cloudflare/cloudflared apache/kafka apache/dubbo kong/kong
    alibaba/nacos nats-io zerotier/zerotierone coturn/coturn akka/akka-core linkerd/linkerd2 panjf2000/gnet dotnet/orleans
    valvesoftware/gamenetworkingsockets higress-group/higress apple/swift-nio ntop/ntopng tokio-rs/mio hazelcast/hazelcast
    moleculerjs/moleculer seaweedfs/seaweedfs ray-project/ray firezone/firezone`,
  "domain:security": `
    aquasecurity falcosecurity crowdsecurity sigstore openssl openssh cloudflare/cfssl gitleaks/gitleaks infisical/infisical
    authelia/authelia goauthentik/authentik gravitational/teleport wazuh/wazuh open-policy-agent/opa kubescape/kubescape
    chaitin/safeline dexidp/dex quay/clair opencti-platform/opencti safing/portmaster evilsocket/opensnitch oisf/suricata
    misp/misp netalertx/netalertx authzed/spicedb future-architect/vuls`,
  "domain:agents": `
    aaif-goose agentscope-ai agno-agi langchain-ai modelcontextprotocol pydantic/pydantic-ai awslabs/mcp prefecthq/fastmcp
    googleapis/mcp-toolbox openai/codex anthropics/claude-code ag-ui-protocol assistant-ui anomalyco/opencode
    browser-use/browser-use browserbase/stagehand charmbracelet/crush cline/cline copilotkit/copilotkit crewaiinc/crewai
    google-gemini/gemini-cli google/adk-go google/adk-js google/adk-python kilo-org/kilocode langflow-ai/langflow
    langgenius/dify letta-ai/letta-code livekit/agents livekit/agents-js mastra-ai/mastra microsoft/agent-framework
    microsoft/semantic-kernel openclaw/openclaw openhands openinterpreter/openinterpreter roocodeinc/roo-code strands-agents
    supercorp-ai/supergateway voltagent/voltagent datawhalechina/hello-agents bytedance/deer-flow a2aproject/a2a
    composiohq/composio upstash/context7 coze-dev/coze-studio camel-ai/camel swe-agent/swe-agent langchain4j/langchain4j`,
};
const skillRepos = new Set(`
  anthropics/skills openai/skills vercel-labs/skills huggingface/skills obra/superpowers addyosmani/agent-skills
  k-dense-ai/scientific-agent-skills obsidianmd/obsidian-skills alirezarezvani/claude-skills phuryn/pm-skills
  jimliu/baoyu-skills kkkkhazix/khazix-skills mvanhorn/last30days-skill nextlevelbuilder/ui-ux-pro-max-skill
  leonxlnx/taste-skill mukul975/anthropic-cybersecurity-skills davila7/claude-code-templates othmanadi/planning-with-files
  garrytan/gstack nvidia/skillspector
`.trim().split(/\s+/));

const skillFeeds = new Set(`
  rss-skills-anthropics rss-skills-openai rss-skills-vercel rss-skills-huggingface
  rss-skills-addyosmani rss-skills-obsidian rss-skills-kdense rss-skills-alirezarezvani rss-skills-jimliu
  rss-skills-khazix rss-skills-composio rss-skills-travisvn
`.trim().split(/\s+/));

function index(entries: Partial<Record<Domain, string>>) {
  return DOMAINS.map(({ tag }) => [tag, new Set(entries[tag]?.trim().split(/\s+/) ?? [])] as const);
}
const feedDomains = index(feeds);
const repositoryDomains = index(owners);

export function catalogTaxonomy(id: string, repository?: string): string[] {
  if (!repository) {
    const selected = feedDomains.flatMap(([tag, ids]) => ids.has(id) ? [tag] : []);
    if (skillFeeds.has(id)) selected.push("source:agent-skills");
    return [...new Set(selected)];
  }
  const repo = repository.toLowerCase();
  const owner = repo.split("/")[0]!;
  const selected: string[] = repositoryDomains.flatMap(([tag, ids]) => ids.has(repo) || ids.has(owner) ? [tag] : []);
  const skills = skillRepos.has(repo);
  if (skills) selected.push("domain:agents", "source:agent-skills");
  return [...new Set([...selected, "domain:open-source", "source:project-releases"])];
}
