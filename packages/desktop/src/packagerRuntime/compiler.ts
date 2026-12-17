import {installAuthoringCompiler} from '@gandi-packager/gandi-runtime/compiler';
import {buildExtensionServiceURLs} from './buildConfig';
import {installOfficialExtensionServiceClientProxy} from './officialExtensionServiceClientProxy';
import {createOfficialExtensionServiceIntegration} from './officialExtensionServices';

const configuredURLs = buildExtensionServiceURLs();
// 沙箱 CSP 不允许联网：主服务脚本由包内资源提供；拆包服务按需加载的同源脚本块
// 交给宿主页按白名单代取，普通导出不受影响（只有 compiler-tool 会装这个代理）。
installOfficialExtensionServiceClientProxy(configuredURLs);

installAuthoringCompiler({
    setup(context, resources) {
        return createOfficialExtensionServiceIntegration({
            vm: context.vm,
            configuredURLs,
            resources,
            usePackagedServices: true
        });
    }
});
