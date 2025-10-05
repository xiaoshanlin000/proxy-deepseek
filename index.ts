import OpenAI from 'openai';
import type {ChatCompletionMessageParam} from 'openai/resources/chat/completions';
import * as yaml from 'js-yaml';
import * as fs from 'fs';
import {existsSync} from 'fs';
import * as path from "node:path";

function getScriptDir() {
    // 环境检测函数
    const isDevelopment = () => {
        // 方法1: 检查是否直接运行 .ts 或 .js 文件
        if (process.argv[1]?.endsWith('.ts') || process.argv[1]?.endsWith('.js')) {
            return true;
        }

        // 方法2: 检查是否有 node_modules 在路径中（开发环境特征）
        if (process.argv[1]?.includes('node_modules')) {
            return false; // 通过 bun run 运行的也算生产环境
        }

        // 方法3: 检查是否在 Bun 的虚拟文件系统中
        if (process.argv[1]?.startsWith('/$bunfs/')) {
            return false;
        }

        // 方法4: 检查 NODE_ENV
        if (process.env.NODE_ENV === 'development') {
            return true;
        }

        return false;
    };

    // 开发环境：使用 process.cwd()
    if (isDevelopment()) {
        return process.cwd();
    }

    const appDir = process.execPath.split('/').slice(0, -1).join('/')

    if (!existsSync(appDir)) {
        throw new Error(`proxy-deepseek 所在目录不存在: ${appDir}`);
    }

    return appDir;
}

const __dirname = getScriptDir();
const __config_name = "proxy-deepseek-config.yaml";

// 配置文件接口
interface AppConfig {
    server: {
        port: number;
    };
    deepseek: {
        apiKey: string;
        baseURL: string;
        defaultModel: string;
    };
    messageStrategy: {
        strategy: 'recent' | 'last_only' | 'all';
        maxMessages: number;
        alwaysKeepSystem: boolean;
    };
    completion: {
        defaultTemperature: number;
        defaultMaxTokens: number;
    };
}

// 读取配置文件
function loadConfig(): AppConfig {
    const configPath = path.join(__dirname, __config_name);
    const defaultConfig: AppConfig = {
        server: {
            port: 30011
        },
        deepseek: {
            apiKey: 'your-deepseek-api-key',
            baseURL: 'https://api.deepseek.com/v1',
            defaultModel: 'deepseek-chat'
        },
        messageStrategy: {
            strategy: 'recent',
            maxMessages: 10,
            alwaysKeepSystem: true
        },
        completion: {
            defaultTemperature: 0.7,
            defaultMaxTokens: 1000
        }
    };

    try {
        if (fs.existsSync(configPath)) {
            const configFile = fs.readFileSync(configPath, 'utf8');
            const userConfig = yaml.load(configFile) as Partial<AppConfig>;

            // 深度合并配置
            return deepMerge(defaultConfig, userConfig);
        } else {
            console.warn(`配置文件 ${configPath} 不存在，使用默认配置`);
            // 创建示例配置文件
            createSampleConfig(defaultConfig);
            return defaultConfig;
        }
    } catch (error) {
        console.error('读取配置文件失败，使用默认配置:', error);
        return defaultConfig;
    }
}

// 深度合并对象
function deepMerge(target: any, source: any): any {
    const result = {...target};

    for (const key in source) {
        if (source[key] instanceof Object && key in target) {
            result[key] = deepMerge(target[key], source[key]);
        } else {
            result[key] = source[key];
        }
    }

    return result;
}

// 创建示例配置文件
function createSampleConfig(sampleConfig: AppConfig) {

    const configPath = path.join(__dirname, __config_name);
    try {
        fs.writeFileSync(configPath, "#strategy值: recent | last_only | all \n" + yaml.dump(sampleConfig), 'utf8');
        console.log(`已创建示例配置文件: ${configPath}`);
        console.log('请编辑该文件并填入你的实际配置, 并重新运行');
    } catch (error) {
        console.error('创建示例配置文件失败:', error);
    }
}

// 加载配置
const CONFIG = loadConfig();

// 初始化 OpenAI 客户端，配置 DeepSeek 接口
const openai = new OpenAI({
    apiKey: CONFIG.deepseek.apiKey,
    baseURL: CONFIG.deepseek.baseURL,
});

// DeepSeek 支持的模型列表
const DEEPSEEK_MODELS = {
    "object": "list",
    "data": [
        {
            "id": "deepseek-chat",
            "object": "model",
            "created": 1686935002,
            "owned_by": "deepseek",
            "root": "deepseek-chat",
            "parent": null,
            "permission": [
                {
                    "id": "modelperm-1",
                    "object": "model_permission",
                    "created": 1686935002,
                    "allow_create_engine": false,
                    "allow_sampling": true,
                    "allow_logprobs": true,
                    "allow_search_indices": false,
                    "allow_view": true,
                    "allow_fine_tuning": false,
                    "organization": "*",
                    "group": null,
                    "is_blocking": false
                }
            ]
        },
        {
            "id": "deepseek-reasoner",
            "object": "model",
            "created": 1686935003,
            "owned_by": "deepseek",
            "root": "deepseek-reasoner",
            "parent": null,
            "permission": [
                {
                    "id": "modelperm-2",
                    "object": "model_permission",
                    "created": 1686935003,
                    "allow_create_engine": false,
                    "allow_sampling": true,
                    "allow_logprobs": true,
                    "allow_search_indices": false,
                    "allow_view": true,
                    "allow_fine_tuning": false,
                    "organization": "*",
                    "group": null,
                    "is_blocking": false
                }
            ]
        }
    ]
};

const server = Bun.serve({
    port: CONFIG.server.port,
    async fetch(req) {
        const url = new URL(req.url);
        const headers = {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
            'Content-Type': 'application/json',
        };

        if (req.method === 'OPTIONS') {
            return new Response(null, {headers});
        }

        try {
            if (url.pathname === '/v1/models' && req.method === 'GET') {
                return handleModelsList();
            }

            if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
                const body = await req.json();
                // @ts-ignore
                const {stream = false} = body;

                if (stream) {
                    return handleStreamCompletion(body);
                } else {
                    return handleRegularCompletion(body);
                }
            }

            if (url.pathname === '/health' && req.method === 'GET') {
                return new Response(JSON.stringify({
                    status: 'ok',
                    service: 'DeepSeek API Server',
                    config: {
                        port: CONFIG.server.port,
                        messageStrategy: CONFIG.messageStrategy.strategy,
                        defaultModel: CONFIG.deepseek.defaultModel
                    }
                }), {headers});
            }

            return new Response(JSON.stringify({error: 'Not found'}), {
                status: 404,
                headers
            });
        } catch (error) {
            console.error('Server error:', error);
            return new Response(JSON.stringify({error: 'Internal server error'}), {
                status: 500,
                headers
            });
        }
    },
});

console.log(`DeepSeek API Server running on http://localhost:${server.port}`);

// 处理模型列表请求
async function handleModelsList() {
    try {
        console.log('Fetching available models...');

        // 尝试从 DeepSeek 获取实时模型列表，失败则返回静态列表
        try {
            const models = await openai.models.list();
            console.log('Successfully fetched models from DeepSeek API');
            return new Response(JSON.stringify(models), {
                headers: {'Content-Type': 'application/json'}
            });
        } catch (error) {
            console.warn('Failed to fetch models from DeepSeek, using static list:', error);
            // 降级到静态列表
            return new Response(JSON.stringify(DEEPSEEK_MODELS), {
                headers: {'Content-Type': 'application/json'}
            });
        }

    } catch (error: any) {
        console.error('Models list error:', error);
        // 确保即使出错也返回静态模型列表
        return new Response(JSON.stringify(DEEPSEEK_MODELS), {
            headers: {'Content-Type': 'application/json'}
        });
    }
}

// 智能消息截断策略
function optimizeMessages(messages: ChatCompletionMessageParam[]): ChatCompletionMessageParam[] {
    console.log(`原始消息数量: ${messages.length}`);

    let optimizedMessages: ChatCompletionMessageParam[] = [];

    // 策略1: 只保留最后一条用户消息
    if (CONFIG.messageStrategy.strategy === 'last_only') {
        const lastUserMessage = messages.reverse().find(msg => msg.role === 'user');
        if (lastUserMessage) {
            optimizedMessages = [lastUserMessage];
        }
        console.log('策略: 只保留最后一条用户消息');
    }
    // 策略2: 保留最近的对话
    else if (CONFIG.messageStrategy.strategy === 'recent') {
        // 始终保留 system message（如果有）
        const systemMessage = CONFIG.messageStrategy.alwaysKeepSystem ? messages.find(msg => msg.role === 'system') : null;

        // 取最后几条消息（排除 system message）
        const recentMessages = messages
            .filter(msg => !systemMessage || msg !== systemMessage)
            .slice(-CONFIG.messageStrategy.maxMessages + (systemMessage ? 1 : 0));

        optimizedMessages = systemMessage ? [systemMessage, ...recentMessages] : recentMessages;
        console.log(`策略: 保留最近 ${CONFIG.messageStrategy.maxMessages} 条消息`);
    }
    // 策略3: 保留所有消息（默认）
    else {
        optimizedMessages = messages;
        console.log('策略: 保留所有消息');
    }

    console.log(`优化后消息数量: ${optimizedMessages.length}`);

    return optimizedMessages;
}

// 改进的消息清理函数
function validateAndCleanMessages(messages: any[]): ChatCompletionMessageParam[] {
    return messages.map((msg, index) => {
        // 基本验证
        if (!msg || typeof msg !== 'object') {
            throw new Error(`Message at index ${index} must be an object`);
        }

        if (!msg.role) {
            throw new Error(`Message at index ${index} is missing role`);
        }

        if (msg.content === undefined || msg.content === null) {
            throw new Error(`Message at index ${index} is missing content`);
        }

        // 验证 role
        const validRoles = ['system', 'user', 'assistant'];
        if (!validRoles.includes(msg.role)) {
            throw new Error(`Invalid role '${msg.role}' at index ${index}. Must be one of: ${validRoles.join(', ')}`);
        }

        let cleanContent: string;

        // 内容处理
        if (typeof msg.content === 'string') {
            cleanContent = msg.content;
        } else if (Array.isArray(msg.content)) {
            // @ts-ignore
            cleanContent = msg.content.map(item => {
                if (item === null || item === undefined) return '';
                if (typeof item === 'string') return item;
                if (typeof item === 'number' || typeof item === 'boolean') return String(item);
                if (typeof item === 'object') {
                    if (item.text && typeof item.text === 'string') return item.text;
                    if (item.content && typeof item.content === 'string') return item.content;
                    return JSON.stringify(item);
                }
                return String(item);
            })// @ts-ignore
                .filter(text => text !== '').join(' ');
        } else if (typeof msg.content === 'object') {
            if (msg.content.text && typeof msg.content.text === 'string') {
                cleanContent = msg.content.text;
            } else if (msg.content.content && typeof msg.content.content === 'string') {
                cleanContent = msg.content.content;
            } else {
                cleanContent = JSON.stringify(msg.content);
            }
        } else {
            cleanContent = String(msg.content);
        }

        const cleanMsg: ChatCompletionMessageParam = {
            role: msg.role as 'system' | 'user' | 'assistant',
            content: cleanContent,
        };

        if (msg.name && typeof msg.name === 'string') {
            if ("name" in cleanMsg) {
                cleanMsg.name = msg.name;
            }
        }

        return cleanMsg;
    });
}

// 处理常规文本补全
async function handleRegularCompletion(body: any) {
    try {
        const {
            messages,
            model = CONFIG.deepseek.defaultModel,
            temperature = CONFIG.completion.defaultTemperature,
            max_tokens = CONFIG.completion.defaultMaxTokens
        } = body;

        console.log('Received request with', messages?.length || 0, 'messages');

        if (!messages || !Array.isArray(messages)) {
            throw new Error('Messages must be an array');
        }

        if (messages.length === 0) {
            throw new Error('Messages array cannot be empty');
        }

        const cleanMessages = validateAndCleanMessages(messages);

        // 关键优化：应用消息截断策略
        const optimizedMessages = optimizeMessages(cleanMessages);

        console.log('Sending optimized messages to DeepSeek API...');

        const completion = await openai.chat.completions.create({
            model,
            messages: optimizedMessages,
            temperature,
            max_tokens,
        });

        console.log('Successfully received response from DeepSeek API');

        return new Response(JSON.stringify(completion), {
            headers: {'Content-Type': 'application/json'}
        });
    } catch (error: any) {
        console.error('Regular completion error:', error);
        return new Response(JSON.stringify({
            error: error.message || 'Completion failed',
            type: 'validation_error'
        }), {
            status: 400,
            headers: {'Content-Type': 'application/json'}
        });
    }
}

// 处理流式文本补全
async function handleStreamCompletion(body: any) {
    try {
        const {
            messages,
            model = CONFIG.deepseek.defaultModel,
            temperature = CONFIG.completion.defaultTemperature,
            max_tokens = CONFIG.completion.defaultMaxTokens
        } = body;

        console.log('Received stream request with', messages?.length || 0, 'messages');

        if (!messages || !Array.isArray(messages)) {
            throw new Error('Messages must be an array');
        }

        if (messages.length === 0) {
            throw new Error('Messages array cannot be empty');
        }

        const cleanMessages = validateAndCleanMessages(messages);

        // 关键优化：应用消息截断策略
        const optimizedMessages = optimizeMessages(cleanMessages);

        console.log('Starting stream with optimized messages...');

        const stream = await openai.chat.completions.create({
            model,
            messages: optimizedMessages,
            temperature,
            max_tokens,
            stream: true,
        });

        const encoder = new TextEncoder();
        const readableStream = new ReadableStream({
            async start(controller) {
                try {
                    for await (const chunk of stream) {
                        const data = `data: ${JSON.stringify(chunk)}\n\n`;
                        controller.enqueue(encoder.encode(data));
                    }
                    controller.enqueue(encoder.encode('data: [DONE]\n\n'));
                    controller.close();
                } catch (error) {
                    console.error('Stream error:', error);
                    const errorData = {
                        error: {
                            message: 'Stream processing failed',
                            type: 'stream_error'
                        }
                    };
                    controller.enqueue(encoder.encode(`data: ${JSON.stringify(errorData)}\n\n`));
                    controller.close();
                }
            }
        });

        return new Response(readableStream, {
            headers: {
                'Content-Type': 'text/plain; charset=utf-8',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                'Access-Control-Allow-Headers': 'Content-Type',
            }
        });
    } catch (error: any) {
        console.error('Stream completion error:', error);
        return new Response(JSON.stringify({
            error: error.message || 'Stream completion failed',
            type: 'validation_error'
        }), {
            status: 400,
            headers: {'Content-Type': 'application/json'}
        });
    }
}