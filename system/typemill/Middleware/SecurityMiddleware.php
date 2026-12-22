<?php

namespace Typemill\Middleware;

#use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Server\RequestHandlerInterface as RequestHandler;
use Psr\Http\Server\MiddlewareInterface;
use Slim\Psr7\Response;
use Slim\Routing\RouteParser;
use Gregwar\Captcha\CaptchaBuilder;

class securityMiddleware implements MiddlewareInterface
{
	protected $router;

	protected $settings;
	
#	protected $flash;

	public function __construct(RouteParser $router, $settings)
	{
		$this->router 		= $router;
		
		$this->settings 	= $settings;
		
#		$this->flash 		= $flash;
	}
	
	public function process(Request $request, RequestHandler $handler) :Response
	{
		if($request->getMethod() == 'POST')
		{
			# api calls are protected by authentication and acl middleware, the form security checks below do not apply
			# basepath from script name, same as in system.php, because route context has no basepath at this point
			$basePath 		= preg_replace('/(.*)\/.*/', '$1', $_SERVER['SCRIPT_NAME'] ?? '');
			$path 			= $request->getUri()->getPath();

			if($basePath !== '' && strpos($path, $basePath) === 0)
			{
				$path = substr($path, strlen($basePath));
			}

			if(strpos($path, '/api/') === 0)
			{
				return $handler->handle($request);
			}

			$params 	= $request->getParsedBody();
			# PSR-7 header name; slim/psr7 >= 1.9 no longer strips an "HTTP_" prefix in getHeader()
			$referer 	= $request->getHeader('Referer');

			# in setup mode the auth-routes are not registered, so redirect to setup instead
			$redirectRoute = (isset($this->settings['setup']) && $this->settings['setup']) ? 'setup.show' : 'auth.login';

			if(!$referer OR $referer == '')
			{
				$response = new Response();

				return $response->withHeader('Location', $this->router->urlFor($redirectRoute))->withStatus(302);
			}

			# CSRF: a referer from another origin means the POST was triggered from an attacker-controlled page
			# (browsers send at least the origin as referer on cross-site form posts), so reject it
			if(!$this->isSameOriginReferer($referer[0], $request))
			{
				if(isset($this->settings['securitylog']) && $this->settings['securitylog'])
				{
					\Typemill\Static\Helpers::addLogEntry('cross-origin referer rejected ' . $referer[0]);
				}

				$response = new Response();

				return $response->withHeader('Location', $this->router->urlFor($redirectRoute))->withStatus(302);
			}

			# simple bot check with honeypot
			if( 
				(isset($params['personal-honey-mail']))
				&& (null !== $params['personal-honey-mail']) 
				&& ($params['personal-honey-mail'] != '') 
			)
			{
				if(isset($this->settings['securitylog']) && $this->settings['securitylog'])
				{
					\Typemill\Static\Helpers::addLogEntry('honeypot ' . $referer[0]);
				}

				$response = new Response();

				# never redirect to the client-controlled referer, only to an internal route
				return $response->withHeader('Location', $this->router->urlFor($redirectRoute))->withStatus(302);
			}

		    # check captcha
			if(isset($_SESSION['captcha']))
			{
				# session phrase and POST field must both be present and non-null,
				# otherwise comparePhrases will receive null and TypeError
				if(
					isset($_SESSION['phrase'])
					&& is_string($_SESSION['phrase'])
					&& (isset($params['captcha']))
					&& (null !== $params['captcha'])
					&& \Gregwar\Captcha\PhraseBuilder::comparePhrases($_SESSION['phrase'], $params['captcha'] )
				)
				{
					# delete captcha because it is solved and should not show up again
					unset($_SESSION['captcha']);

					# delete phrase because can't use twice
					unset($_SESSION['phrase']);
				}
				else
				{
					# delete phrase because can't use twice, but keep captcha so it shows up again
			        unset($_SESSION['phrase']);

			        # set session to error
				    $_SESSION['captcha'] = 'error';

					if(
						isset($this->settings['securitylog']) 
						&& $this->settings['securitylog']
					)
					{
						\Typemill\Static\Helpers::addLogEntry('wrong captcha ' . $referer[0]);
					}

			        # and add message that captcha is empty
#					$this->flash->addMessage('error', 'Captcha is wrong.');

					$response = new Response();

					# never redirect to the client-controlled referer, only to an internal route
					return $response->withHeader('Location', $this->router->urlFor($redirectRoute))->withStatus(302);
				}
			}

/*
			#check google recaptcha
			if( null !== $request->getParam('g-recaptcha-response') )
			{
				$recaptchaApi 		= 'https://www.google.com/recaptcha/api/siteverify';
				$settings			= $this->c->get('settings');
				$secret				= isset($settings['plugins'][$pluginName]['recaptcha_secretkey']) ? $settings['plugins'][$pluginName]['recaptcha_secretkey'] : false;
				$recaptchaRequest 	= ['secret' => $secret, 'response' => $request->getParam('g-recaptcha-response')];

				# use key 'http' even if you send the request to https://...
				$options = array(
					'http' => array(
						'header'  => "Content-type: application/x-www-form-urlencoded\r\n",
						'method'  => 'POST',
						'content' => http_build_query($recaptchaRequest),
						'timeout' => 5
					)
				);

				$context  	= stream_context_create($options);
				$result 	= file_get_contents($recaptchaApi, false, $context);
				$result		= json_decode($result);
				
				if ($result === FALSE || $result->success === FALSE)
				{
					if(isset($this->settings['securitylog']) && $this->settings['securitylog'])
					{
						\Typemill\Models\Helpers::addLogEntry('wrong google recaptcha ' . $referer[0]);
					}

			        # and add message that captcha is empty
					$this->flash->addMessage('error', 'Captcha is wrong.');
					return $response->withRedirect($referer[0]);
				}
			}
*/			
		}
		
		$response = $handler->handle($request);

		return $response;		
	}

	/**
	 * CSRF check that does not depend on proxy configuration.
	 * Browsers tell us in Sec-Fetch-Site whether the request comes from the same
	 * origin, and a page cannot forge that header. Only if it is missing (old
	 * browsers, scripts), compare the host of the referer against the request
	 * host, the Host header and the configured fqdn. Scheme and port are ignored
	 * on purpose, because they are unreliable behind a reverse proxy.
	 */
	protected function isSameOriginReferer(string $referer, Request $request) :bool
	{
		$fetchSite = strtolower(trim($request->getHeaderLine('Sec-Fetch-Site')));

		if($fetchSite !== '')
		{
			return in_array($fetchSite, ['same-origin', 'none'], true);
		}

		$refererHost = parse_url($referer, PHP_URL_HOST);

		if(!is_string($refererHost) OR $refererHost === '')
		{
			return false;
		}

		$allowedHosts = [
			$request->getUri()->getHost(),
			parse_url('http://' . ($request->getServerParams()['HTTP_HOST'] ?? ''), PHP_URL_HOST)
		];

		$fqdn = trim((string) ($this->settings['fqdn'] ?? ''));

		if($fqdn !== '')
		{
			$fqdn 			= preg_match('#^https?://#i', $fqdn) ? $fqdn : 'https://' . $fqdn;
			$allowedHosts[] = parse_url($fqdn, PHP_URL_HOST);
		}

		$allowedHosts = array_map('strtolower', array_filter($allowedHosts, 'is_string'));

		return in_array(strtolower($refererHost), $allowedHosts, true);
	}
}