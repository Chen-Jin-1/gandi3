// Each port belongs to a single catalog entry for the lifetime of one project.
// None of these names are taken from project metadata, a block opcode or a URL.
export interface ExtensionPolicy {
    identity?: boolean;
    project?: boolean;
    hosts?: string[];
    methods?: string[];
    services?: string[];
}

const policies = new Map<string, ExtensionPolicy>([
    ['CCWMMO', {identity: true, project: true, hosts: ['mmoHost'], methods: ['sendPlayEventCode']}],
    ['CCWData', {
        identity: true, project: true, methods: ['preActionInterceptor', 'sendPlayEventCode'],
        services: ['get', 'getList', 'set']
    }],
    ['CCWAdvance', {identity: true, methods: ['getDeviceType', 'showShare']}],
    ['moreSensing', {identity: true}],
    ['WitCatIndexedDB', {project: true}],
    ['WitCatGameVoice', {identity: true, project: true, hosts: ['gandiMainHost']}],
    ['GandiPython', {identity: true, project: true}],
    ['GandiAIHub', {project: true, hosts: ['gandiMainHost']}],
    ['CCWLab', {project: true, hosts: ['gandiMainHost']}],
    ['community', {identity: true, methods: [
        'isMyFans', 'isLiked', 'getCoinCount', 'redirect', 'setAvatar', 'requestCoins', 'commentWithStageSnapshot',
        'isFollowed', 'isLikedProject', 'isFavoriteProject', 'getProjectStats', 'requestFollow', 'showShare'
    ]}],
    ['GandiMedia', {services: ['fetchMediaVideoList', 'fetchMediaAudioList']}],
    ['GandiAchievementAndLeaderboard', {services: [
        'showLeaderboard', 'insertLeaderboard', 'getUserInfoFromLeaderboard', 'getUserRankingInLeaderboard',
        'showAchievementList', 'obtainAchievement', 'hasAchievement', 'hasAchievementByTemplateId',
        'getAchieveList', 'updateAchievementExtra', 'getLeaderboardList'
    ]}],
    ['GandiEconomy', {services: [
        'getSmartContractList', 'getSmartContractEarningByContractId', 'getSmartContractAccountByContractId',
        'showSmartContractDetail', 'requestExecuteSmartContract', 'showSmartContractInjectionModal'
    ]}]
]);

export const policyFor = (id: string): ExtensionPolicy | undefined => policies.get(id);

export interface ExtensionContext {
    project: string | null;
    user: {userId: string; userName: string; avatar?: string} | null;
    hosts: Record<string, string>;
    methods: string[];
    services: string[];
}

export type ExtensionResponse =
    | {type: 'context'; context: ExtensionContext}
    | {type: 'result'; request: number; ok: boolean; result?: unknown}
    | {type: 'unavailable'};

export interface ExtensionRequest {
    request: number;
    method: string;
    args: unknown[];
}
