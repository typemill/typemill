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
			$referer 	= $request->getHeader('HTTP_REFERER');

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
	 * Checks that the referer points to the same origin as the request.
	 * The configured fqdn is the canonical origin when set (scheme included),
	 * otherwise the request's own host is used and the scheme is ignored,
	 * so setups behind a reverse proxy keep working.
	 */
	protected function isSameOriginReferer(string $referer, Request $request) :bool
	{
		$refererParts = parse_url($referer);

		if($refererParts === false OR !isset($refererParts['host']) OR $refererParts['host'] === '')
		{
			return false;
		}

		if(isset($this->settings['fqdn']) && trim($this->settings['fqdn']) !== '')
		{
			$fqdn 		= trim($this->settings['fqdn']);
			$fqdn 		= preg_match('#^https?://#i', $fqdn) ? $fqdn : 'https://' . $fqdn;
			$expected 	= parse_url($fqdn);

			if($expected === false OR !isset($expected['host']))
			{
				return false;
			}

			# scheme can be compared because the fqdn defines the canonical one
			if(
				isset($expected['scheme'])
				&& isset($refererParts['scheme'])
				&& strtolower($expected['scheme']) !== strtolower($refererParts['scheme'])
			)
			{
				return false;
			}
		}
		else
		{
			$expected = [
				'host' 	=> $request->getUri()->getHost(),
				'port' 	=> $request->getUri()->getPort()
			];
		}

		if(strtolower($refererParts['host']) !== strtolower($expected['host']))
		{
			return false;
		}

		# compare ports only when the expected origin defines one explicitly
		if(isset($expected['port']) && $expected['port'] !== null)
		{
			$refererPort = isset($refererParts['port'])
				? $refererParts['port']
				: (isset($refererParts['scheme']) && strtolower($refererParts['scheme']) == 'http' ? 80 : 443);

			if($refererPort !== $expected['port'])
			{
				return false;
			}
		}

		return true;
	}
}